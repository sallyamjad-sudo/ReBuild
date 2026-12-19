import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import {
  BarcodeFormat,
  BinaryBitmap,
  DecodeHintType,
  HybridBinarizer,
  MultiFormatReader,
  RGBLuminanceSource,
} from '@zxing/library';
import { encodeLabel, renderLabel } from './traceability-label.js';
import {
  encodeIdentifier,
  parseIdentifier,
  reference,
  type codeView,
} from './traceability-policy.js';
import { compareHistory, readCursor } from './traceability-history.service.js';

function decode(data: Buffer, format: BarcodeFormat) {
  const png = PNG.sync.read(data);
  const pixels = new Uint8ClampedArray(png.width * png.height);
  for (let offset = 0; offset < pixels.length; offset++)
    pixels[offset] = png.data[offset * 4];
  return new MultiFormatReader()
    .decode(
      new BinaryBitmap(
        new HybridBinarizer(
          new RGBLuminanceSource(pixels, png.width, png.height),
        ),
      ),
      new Map([[DecodeHintType.POSSIBLE_FORMATS, [format]]]),
    )
    .getText();
}
describe('Traceability payloads and printed symbols', () => {
  it('makes compact versioned values and rejects external URLs and malformed input', () => {
    const values = Array.from({ length: 100 }, encodeIdentifier);
    expect(new Set(values).size).toBe(100);
    expect(
      values.every(
        (value) =>
          value.length === 35 && parseIdentifier(value.toLowerCase()) === value,
      ),
    ).toBe(true);
    const [value] = values;
    expect(
      parseIdentifier('https://example.invalid/?code=' + value),
    ).toBeNull();
    expect(parseIdentifier('RB1javascript')).toBeNull();
    expect(parseIdentifier('x'.repeat(1000))).toBeNull();
    expect(reference({ kind: 'BATCH', id: 'batch' })).toEqual({
      materialBatchId: 'batch',
      inventoryStockId: null,
    });
    expect(reference({ kind: 'STOCK', id: 'stock' })).toEqual({
      materialBatchId: null,
      inventoryStockId: 'stock',
    });
  });

  it('decodes strict QR and Code 128 PNG outputs', async () => {
    const qr = encodeIdentifier(),
      linear = encodeIdentifier();
    expect(decode(await encodeLabel(qr, 'QR'), BarcodeFormat.QR_CODE)).toBe(qr);
    expect(
      decode(await encodeLabel(linear, 'BARCODE'), BarcodeFormat.CODE_128),
    ).toBe(linear);
    expect(() =>
      decode(Buffer.from('broken'), BarcodeFormat.QR_CODE),
    ).toThrow();
  });

  it('decodes both symbols in a printable label and escapes catalog text', async () => {
    const qr = encodeIdentifier(),
      linear = encodeIdentifier();
    const svg = (
      await renderLabel(
        {
          material: { name: '<steel & zinc>', code: 'RB' },
          batchCode: 'Batch A',
          kind: 'STOCK',
          generatedAt: new Date('2026-12-06'),
        } as ReturnType<typeof codeView>,
        [
          { value: qr, type: 'QR' },
          { value: linear, type: 'BARCODE' },
        ],
      )
    ).toString();
    const embedded = [
      ...svg.matchAll(/data:image\/png;base64,([A-Za-z0-9+/=]+)/g),
    ].map((row) => Buffer.from(row[1], 'base64'));
    expect(embedded).toHaveLength(2);
    expect(decode(embedded[0], BarcodeFormat.QR_CODE)).toBe(qr);
    expect(decode(embedded[1], BarcodeFormat.CODE_128)).toBe(linear);
    expect(svg).toContain('&lt;steel &amp; zinc&gt;');
    expect(svg).toContain(qr);
    expect(svg).toContain(linear);
  });

  it('orders events by date and stable event identity and validates history cursors', () => {
    const at = new Date('2026-12-06');
    expect(
      [
        { id: 'A', at },
        { id: 'Z', at },
      ]
        .sort(compareHistory)
        .map((row) => row.id),
    ).toEqual(['Z', 'A']);
    expect(() => readCursor('impossible')).toThrow();
  });
});
