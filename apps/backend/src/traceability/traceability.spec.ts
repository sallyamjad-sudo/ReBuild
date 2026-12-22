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

function decode(data: Buffer, format: BarcodeFormat, pure = false) {
  const png = PNG.sync.read(data);
  const pixels = new Uint8ClampedArray(png.width * png.height);
  for (let offset = 0; offset < pixels.length; offset++)
    pixels[offset] = png.data[offset * 4];
  const hints = new Map<DecodeHintType, unknown>([[DecodeHintType.POSSIBLE_FORMATS, [format]]]);
  // The extracted PNG contains one unrotated, uncropped symbol, with no scene to detect.
  if (pure) hints.set(DecodeHintType.PURE_BARCODE, true);
  return new MultiFormatReader()
    .decode(
      new BinaryBitmap(
        new HybridBinarizer(
          new RGBLuminanceSource(pixels, png.width, png.height),
        ),
      ),
      hints,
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

  it.each([
    'RB16039D25562E23444DBA6C2A57AC6D990',
    'RB1CC36C699EA998BFEC6C03A49B3413301',
    'RB10D4635BBAA4ED368DBFE99738095E64C',
    'RB1DEBC9E383E1E590D00958CA7BDC2BEE2',
    'RB1CAD02FAF38B1E39B8B3429EADAA9291C',
    'RB100397B41E259C4E88A165DA5CF646D7C',
    'RB18EC574F9BDD558DECE30EEE8914DBA25',
    'RB1E1EEC6F23D13AA9211A0233339A12735',
  ])('round trips a previously failing QR PNG and printed image %s', async value => {
    const png = await encodeLabel(value, 'QR');
    const image = PNG.sync.read(png);
    expect(image.width).toBe(image.height);
    expect(image.width).toBeGreaterThanOrEqual(290);
    const svg = (await renderLabel({
      material: {name:'Steel',code:'RB'}, batchCode:'Batch',kind:'STOCK',generatedAt:new Date(0),
    } as ReturnType<typeof codeView>, [{ value, type:'QR' }])).toString();
    expect(svg).toContain('data:image/png;base64,' + png.toString('base64'));
    expect(decode(png, BarcodeFormat.QR_CODE, true)).toBe(value);
  });

  it('detects a printed QR without pure-image hints', async () => {
    const value = 'RB1' + 'A'.repeat(32);
    expect(decode(await encodeLabel(value,'QR'), BarcodeFormat.QR_CODE)).toBe(value);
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
    expect(decode(embedded[0], BarcodeFormat.QR_CODE, true)).toBe(qr);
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
