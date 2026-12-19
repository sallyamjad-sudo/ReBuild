import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

let vite, Scanner, Overview, PassportView, TimelineList, imageSize
before(async () => {
  vite = await createServer({ configFile: false, cacheDir: 'node_modules/.vite-traceability-render',
    server: { middlewareMode: true, hmr: false, ws: false }, esbuild: { jsx: 'automatic' } })
  const load = name => vite.ssrLoadModule('/src/pages/Traceability/' + name)
  const [scanner, workspace, passport, decoder] = await Promise.all([
    load('TraceabilityScanner.tsx'), load('TraceabilityWorkspace.tsx'), load('TraceabilityPassport.tsx'),
    load('traceability-decoder.ts'),
  ])
  Scanner = scanner.default
  Overview = workspace.Overview
  PassportView = passport.PassportView
  TimelineList = passport.TimelineList
  imageSize = decoder.imageSize
})
after(async () => { await vite?.close() })

const render = (component, props) => renderToStaticMarkup(createElement(component, props))
const access = { session: { accessToken: 'fixture', name: 'QA', expiresAt: Date.now() + 60_000 }, expire() {} }
const code = 'RB11234567890ABCDEF1234567890ABCDEF'

test('scanner keeps a local identifier and shipment context and exposes multiple input methods', () => {
  const shipmentId = '89edeb6c-d138-461d-b445-1effd2ee38af'
  const html = render(Scanner, { access, canScan: true, initialCode: code, operation: 'RECEIPT', shipmentId })
  assert.match(html, new RegExp(code))
  assert.match(html, new RegExp(shipmentId))
  assert.match(html, /Start camera/)
  assert.match(html, /Handheld scanner/)
  assert.match(html, /accept="image\/png,image\/jpeg"/)
  assert.match(html, /Validate identifier/)
  assert.doesNotMatch(render(Scanner, { access, canScan: false }), /Start camera|Validate identifier/)
})

test('passport renders separate location balances and custody sourced from an actual handoff shape', () => {
  const balance = { physical: '1', usable: '1', quarantined: '0', damaged: '0', reserved: '0', available: '1' }
  const locations = ['QA Warehouse', 'QA Receiving Site']
  const data = { material: { baseUnit: 'pieces' }, totals: { ...balance, physical: '2' }, stocks: locations.map((name, index) =>
    ({ id: String(index), location: { name }, issues: [], ...balance })) }
  const html = render(PassportView, { data, tab: 'Inventory', access })
  assert.match(html, /QA Warehouse/)
  assert.match(html, /QA Receiving Site/)
  assert.match(html, /1 piece</)
  assert.doesNotMatch(html, /1 pieces/)
  const custody = render(TimelineList, { unit: 'pieces', custody: true, records: [{ id: 'receipt',
    at: '2026-12-06T09:00:00.000Z', type: 'TRANSFER_RECEIPT', location: { name: locations[0] },
    destination: { name: locations[1] }, actor: { firstName: 'QA', lastName: 'Receiver' }, quantity: '1',
  }] })
  assert.match(custody, /QA Warehouse.*to QA Receiving Site.*QA Receiver/)
  assert.match(custody, /1 piece</)
})

test('dashboard shows separate target denominators and an unavailable rate without attempts', () => {
  const html = render(Overview, { data: { activeQr: 2, activeBarcodes: 1, revoked: 0,
    batches: { total: 3, covered: 1 }, stocks: { total: 6, covered: 2 },
    scans: { successRate: null, success: 0, invalid: 0, denied: 0 }, capabilities: { alerts: false }, alerts: [], recent: [],
  } })
  assert.match(html, /1 of 3/)
  assert.match(html, /2 of 6/)
  assert.match(html, /Recorded scan success<\/span><strong>Unavailable/)
  assert.doesNotMatch(html, /Operational alerts/)
})

test('image decoder validates PNG and JPEG headers before creating a bitmap', () => {
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 11, 0, 0, 0, 13])
  assert.deepEqual(imageSize(png.buffer), { width: 11, height: 13 })
  const jpeg = new Uint8Array([255, 216, 255, 192, 0, 8, 8, 0, 19, 0, 17, 1])
  assert.deepEqual(imageSize(jpeg.buffer), { width: 17, height: 19 })
  assert.equal(imageSize(new Uint8Array(32).buffer), undefined)
})
