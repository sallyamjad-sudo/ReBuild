import {
  BadRequestException,
  Injectable,
  PayloadTooLargeException,
} from '@nestjs/common';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '../generated/prisma/client.js';

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
export const uploadLimit = 5 * 1024 * 1024;
const maxDimension = 4096;
const maxPixels = 12_000_000;

function invalid(): never {
  throw new BadRequestException(
    'Upload a valid non-interlaced 8-bit RGB or RGBA PNG image',
  );
}

function chunk(type: string, data: Buffer) {
  const buffer = Buffer.alloc(data.length + 12);
  buffer.writeUInt32BE(data.length);
  buffer.write(type, 4, 'ascii');
  data.copy(buffer, 8);
  buffer.writeUInt32BE(crc32(buffer.subarray(4, -4)), buffer.length - 4);
  return buffer;
}

export function sanitizeEvidence(
  data: Buffer,
  fileLimit = uploadLimit,
  dimensionLimit = maxDimension,
) {
  if (data.length > fileLimit)
    throw new PayloadTooLargeException(
      'Evidence exceeds the configured file limit',
    );
  if (!data.subarray(0, 8).equals(signature)) invalid();
  let width = 0;
  let height = 0;
  let channels = 0;
  let header: Buffer | undefined;
  let ended = false;
  let imageEnded = false;
  const imageChunks: Buffer[] = [];
  let offset = 8;
  for (; offset + 12 <= data.length;) {
    const size = data.readUInt32BE(offset);
    const next = offset + 12 + size;
    if (next > data.length) invalid();
    const type = data.toString('latin1', offset + 4, offset + 8);
    const bytes = data.subarray(offset + 8, next - 4);
    if (
      !/^[A-Za-z]{4}$/.test(type) ||
      crc32(data.subarray(offset + 4, next - 4)) !== data.readUInt32BE(next - 4)
    )
      invalid();
    if (offset === 8 && type !== 'IHDR') invalid();
    offset = next;
    if (imageChunks.length && type !== 'IDAT') imageEnded = true;
    if (type === 'IHDR') {
      if (header || size !== 13) invalid();
      header = bytes;
      width = bytes.readUInt32BE(0);
      height = bytes.readUInt32BE(4);
      if (
        !width ||
        !height ||
        bytes[8] !== 8 ||
        ![2, 6].includes(bytes[9]) ||
        bytes[10] ||
        bytes[11] ||
        bytes[12]
      )
        invalid();
      if (
        width > dimensionLimit ||
        height > dimensionLimit ||
        width * height > maxPixels
      )
        throw new PayloadTooLargeException(
          'Image dimensions exceed the configured limits',
        );
      channels = bytes[9] === 2 ? 3 : 4;
    } else if (type === 'IDAT') {
      if (imageEnded) invalid();
      imageChunks.push(bytes);
    } else if (type === 'IEND') {
      if (size !== 0) invalid();
      ended = true;
      break;
    } else if (
      !/^[a-z]/.test(type) ||
      ['acTL', 'fcTL', 'fdAT', 'tRNS'].includes(type)
    )
      invalid();
  }
  if (!header || !ended || offset !== data.length || !imageChunks.length)
    invalid();
  const stride = 1 + width * channels;
  const decodedLength = stride * height;
  const compressed = Buffer.concat(imageChunks);
  let decoded: Buffer;
  try {
    const result = inflateSync(compressed, {
      maxOutputLength: decodedLength,
      info: true,
    }) as unknown as {
      buffer: Buffer;
      engine: { bytesWritten: number };
    };
    if (result.engine.bytesWritten !== compressed.length) invalid();
    decoded = result.buffer;
  } catch {
    return invalid();
  }
  if (decoded.length !== decodedLength) invalid();
  for (let row = 0; row < height; row++)
    if (decoded[row * stride] > 4) invalid();
  const content = Buffer.concat([
    signature,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(decoded)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  if (content.length > fileLimit)
    throw new PayloadTooLargeException(
      'Sanitized evidence exceeds the configured file limit',
    );
  return {
    content,
    width,
    height,
    mediaType: 'image/png',
    size: content.length,
  };
}

export function evidenceFilename(name: string) {
  const safe = name
    .normalize()
    .replace(/[^\p{L}\p{N} ._-]/gu, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 170);
  return safe || 'evidence.png';
}

@Injectable()
export class DamageEvidenceStore {
  readonly countLimit: number;
  private readonly bytes: number;
  private readonly dimensions: number;

  constructor(config: ConfigService) {
    this.countLimit = this.limit(config, 'DAMAGE_EVIDENCE_COUNT', 30, 100);
    this.bytes = this.limit(
      config,
      'DAMAGE_EVIDENCE_BYTES',
      uploadLimit,
      uploadLimit,
    );
    this.dimensions = this.limit(
      config,
      'DAMAGE_EVIDENCE_DIMENSION',
      maxDimension,
      maxDimension,
    );
  }

  private limit(
    config: ConfigService,
    key: string,
    fallback: number,
    maximum: number,
  ) {
    const value = Number(config.get(key) ?? fallback);
    if (!Number.isSafeInteger(value) || value < 1 || value > maximum)
      throw new Error(`Invalid ${key}`);
    return value;
  }

  prepare(
    file:
      { buffer: Buffer; originalname: string; mimetype: string } | undefined,
  ) {
    if (!file || file.mimetype !== 'image/png') invalid();
    return {
      filename: evidenceFilename(file.originalname),
      ...sanitizeEvidence(file.buffer, this.bytes, this.dimensions),
    };
  }

  write(
    tx: Prisma.TransactionClient,
    metadata: Prisma.DamageEvidenceUncheckedCreateInput,
    content: Buffer,
  ) {
    return tx.damageEvidence.create({
      data: {
        ...metadata,
        image: { create: { content: Uint8Array.from(content) } },
      },
    });
  }

  read(tx: Prisma.TransactionClient, id: string) {
    return tx.damageEvidenceImage.findUnique({
      where: { evidenceId: id },
      select: { content: true },
    });
  }
}
