import { BrowserMultiFormatReader } from '@zxing/browser'
import { BarcodeFormat, DecodeHintType } from '@zxing/library'

export function decoder() {
  const reader = new BrowserMultiFormatReader()
  reader.possibleFormats = [BarcodeFormat.QR_CODE, BarcodeFormat.CODE_128]
  return reader
}

function jpegSize(view: DataView) {
  let offset = 2
  while (offset + 4 < view.byteLength && view.getUint8(offset) === 255) {
    const marker = view.getUint8(offset + 1)
    if (marker === 255) { offset += 1; continue }
    if (marker === 0xda || marker === 0xd9) break
    const length = view.getUint16(offset + 2)
    if (length < 2 || offset + 2 + length > view.byteLength) break
    if ([0xc0, 0xc1, 0xc2, 0xc3].includes(marker) && length >= 8)
      return { height: view.getUint16(offset + 5), width: view.getUint16(offset + 7) }
    offset += length + 2
  }
}

export function imageSize(bytes: ArrayBuffer) {
  const view = new DataView(bytes)
  if (view.byteLength >= 24 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a &&
      view.getUint32(8) === 13 && view.getUint32(12) === 0x49484452)
    return { width: view.getUint32(16), height: view.getUint32(20) }
  if (view.byteLength >= 4 && view.getUint16(0) === 0xffd8) return jpegSize(view)
}

export function paint(canvas: HTMLCanvasElement, frame: CanvasImageSource, width: number, height: number) {
  const scale = Math.min(1, 1800 / Math.max(width, height))
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true })
  if (!context) throw new Error('This browser cannot prepare the image.')
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(frame, 0, 0, canvas.width, canvas.height)
}

// Keep camera/scene detection first. A square exported PNG can also be a single symbol.
export function decodeUploadedCanvas(canvas: HTMLCanvasElement): string {
  try {
    return decoder().decodeFromCanvas(canvas).getText()
  } catch (error) {
    if (canvas.width !== canvas.height) throw error
    const single = new BrowserMultiFormatReader()
    single.setHints(new Map<DecodeHintType, unknown>([
      [DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.QR_CODE]],
      [DecodeHintType.PURE_BARCODE, true],
    ]))
    return single.decodeFromCanvas(canvas).getText()
  }
}

export async function decodeImage(file: File) {
  if (!file.size || file.size > 8 * 1024 * 1024) throw new Error('Choose a PNG or JPEG under 8 MB.')
  const dimensions = imageSize(await file.arrayBuffer())
  if (!dimensions || !dimensions.width || !dimensions.height)
    throw new Error('Choose a valid PNG or JPEG image.')
  if (Math.max(dimensions.width, dimensions.height) > 6000 || dimensions.width * dimensions.height > 24_000_000)
    throw new Error('Image dimensions exceed the upload limit.')
  const image = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    paint(canvas, image, image.width, image.height)
    try { return decodeUploadedCanvas(canvas) }
    catch { throw new Error('No readable QR or Code 128 identifier was found in this image.') }
  } finally { image.close() }
}
