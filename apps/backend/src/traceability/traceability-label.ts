import { ConflictException } from '@nestjs/common';
import bwip from 'bwip-js';
import { parseIdentifier, type codeView } from './traceability-policy.js';

export function encodeLabel(value: string, type: 'QR' | 'BARCODE') {
  if (parseIdentifier(value) !== value)
    throw new ConflictException(
      'Replace this historical identifier to print a supported label',
    );
  return bwip.toBuffer({
    bcid: type === 'QR' ? 'qrcode' : 'code128',
    text: value,
    scale: type === 'QR' ? 5 : 3,
    // A fixed bar height distorts the square module grid of a QR symbol.
    ...(type === 'BARCODE' ? { height: 13 } : {}),
    paddingwidth: type === 'QR' ? 4 : 12,
    paddingheight: type === 'QR' ? 4 : 3,
    backgroundcolor: 'FFFFFF',
  });
}

const xmlEntities: Record<string, string> = {
  '<': '&lt;',
  '>': '&gt;',
  '&': '&amp;',
  '"': '&quot;',
  "'": '&apos;',
};
const xml = (text: string) =>
  Array.from(text, (character) =>
    character.charCodeAt(0) < 32 ? ' ' : (xmlEntities[character] ?? character),
  ).join('');

export async function renderLabel(
  label: ReturnType<typeof codeView>,
  codes: { value: string; type: 'QR' | 'BARCODE' }[],
) {
  const width = 680;
  const header = [
    '<text x="26" y="34" font-size="23" font-weight="bold">ReBuild</text>',
    `<text x="26" y="59" font-size="19" font-weight="bold">${xml(label.material.name.slice(0, 55))}</text>`,
    `<text x="26" y="82" font-size="14">${xml(label.material.code.slice(0, 32))} / Batch ${xml(label.batchCode.slice(0, 34))}</text>`,
    `<text x="26" y="101" font-size="13">${label.kind === 'BATCH' ? 'Material batch' : 'Inventory stock'} · Issued ${label.generatedAt.toISOString().slice(0, 10)}</text>`,
  ];
  let y = 110;
  for (const code of codes) {
    const png = await encodeLabel(code.value, code.type);
    const imageWidth = png.readUInt32BE(16);
    const imageHeight = png.readUInt32BE(20);
    const ratio = Math.min(1, (width - 40) / imageWidth);
    const w = Math.floor(imageWidth * ratio);
    const h = Math.floor(imageHeight * ratio);
    header.push(
      `<image x="20" y="${y}" width="${w}" height="${h}" href="data:image/png;base64,${png.toString('base64')}"/>`,
    );
    y += h + 17;
    header.push(
      `<text x="26" y="${y}" font-family="monospace" font-size="15">${xml(code.value)}</text>`,
    );
    y += 15;
  }
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${y}" viewBox="0 0 ${width} ${y}"><rect width="100%" height="100%" fill="white"/><g font-family="sans-serif" fill="black">${header.join('')}</g></svg>`,
  );
}
