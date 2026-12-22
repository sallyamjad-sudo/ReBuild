import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import {
  encodeLabel,
  renderLabel,
} from '../../backend/dist/traceability/traceability-label.js'
const { PNG } = createRequire(
  new URL('../../backend/package.json', import.meta.url),
)('pngjs')
const vite = await createServer({
  configFile: false,
  cacheDir: 'node_modules/.vite-qr-probe',
  server: { middlewareMode: true, hmr: false, ws: false },
})
try {
  const { decodeUploadedCanvas } = await vite.ssrLoadModule(
    '/src/pages/Traceability/traceability-decoder.ts',
  )
  const counts = [0, 0],
    direct = [0, 0]
  for (let i = 0; i < 180; i++) {
    const code =
      'RB1' +
      createHash('sha256')
        .update('fixture' + i)
        .digest('hex')
        .slice(0, 32)
        .toUpperCase()
    const svg = (
      await renderLabel(
        {
          material: { name: 'Steel', code: 'RB' },
          batchCode: 'A',
          kind: 'STOCK',
          generatedAt: new Date(0),
        },
        ['QR', 'BARCODE'].map((type) => ({ value: code, type })),
      )
    ).toString()
    const data = [...svg.matchAll(/data:image\/png;base64,([A-Za-z0-9+/=]+)/g)]
    for (const [j, type] of ['QR', 'BARCODE'].entries()) {
      const png = Buffer.from(data[j][1], 'base64')
      const raw = await encodeLabel(code, type)
      if (raw.equals(png)) direct[j]++
      const image = PNG.sync.read(png)
      const canvas = {
        width: image.width,
        height: image.height,
        getContext() {
          return {
            getImageData() {
              return image
            },
          }
        },
      }
      if (decodeUploadedCanvas(canvas) === code) counts[j]++
    }
  }
  assert.deepEqual(direct, [180, 180])
  assert.deepEqual(counts, [180, 180])
  console.log(
    'identical standalone PNG',
    direct,
    'decoded QR / barcode',
    counts,
  )
} finally {
  await vite.close()
}
