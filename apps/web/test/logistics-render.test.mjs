import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

let vite
let View
let DriverTrip
let routing
let WorkspaceEntry
before(async () => {
  vite = await createServer({ configFile: false, cacheDir: 'node_modules/.vite-logistics-render',
    server: { middlewareMode: true, hmr: false, ws: false } })
  View = (await vite.ssrLoadModule('/src/pages/TransferLogistics/LogisticsView.tsx')).LogisticsView
  DriverTrip = (await vite.ssrLoadModule('/src/pages/TransferLogistics/DriverWorkspace.tsx')).DriverTripView
  routing = (await vite.ssrLoadModule('/src/pages/Projects/workspace-routing.ts')).workspaceRouting
  WorkspaceEntry = (await vite.ssrLoadModule('/src/pages/Projects/ProjectsPage.tsx')).default
})
after(async () => { await vite?.close() })

const pickup = { id: 'harbor', name: 'Harbor Warehouse', project: 'Harbor Tower', kind: 'Warehouse', address: null }
const destination = { id: 'east', name: 'Harbor East', project: 'Harbor Tower', kind: 'Site', address: null }
const route = { provider: 'STRAIGHT_LINE', path: [], distanceKm: 2.5, travelMinutes: 4 }
const source = { id: 'reservation', location: pickup, quantity: '16.5', batchCode: 'WP-19', route, canPlan: true, blocker: null }
const workspace = {
  material: 'Waterproofing membrane', unit: 'kg', requestedQuantity: '24.5', reservedQuantity: '24.5',
  destination, sources: [source], recommendedSourceId: source.id, transfers: [],
}
const shipment = {
  id: 'transfer', status: 'IN_TRANSIT', route, source: pickup, destination, batchCode: 'WP-19',
  material: workspace.material, unit: workspace.unit, quantity: '16.5', actions: ['START_DEMO', 'ARRIVE'], canReportPosition: true,
  events: [{ id: 'event', type: 'DISPATCHED', occurredAt: '2026-12-05T10:01:00.000Z' }],
}
const render = props => renderToStaticMarkup(createElement(View, {
  workspace, source, busy: false, onSource() {}, onShipment() {}, onCreate() {}, onAction() {}, onPosition() {}, ...props,
}))

test('renders the planning dashboard with pickup, destination, reserve quantity and a clear creation control', () => {
  const html = render()
  for (const label of ['Waterproofing membrane', 'Route overview', 'Harbor Warehouse', 'Harbor East',
    'Recommended', 'Reserved at pickup', '16.5 kg', `${(2.5).toLocaleString()} km`, '4 min', 'Create transfer']) assert.ok(html.includes(label), label)
  assert.match(html, /max="16.5"/)
  const locked = render({ source: { ...source, canPlan: false, blocker: 'Urgent demand is protected' } })
  assert.match(locked, /Urgent demand is protected/)
  assert.doesNotMatch(locked, /Create transfer/)
})

test('shows demo provenance and progress with shipment controls and activity', () => {
  const html = render({ selectedShipmentId: shipment.id, shipment: { ...shipment,
    tracking: { mode: 'DEMO', position: null, running: true, progress: .5, updatedAt: null },
    actions: ['STOP_DEMO', 'ARRIVE'],
  } })
  assert.match(html, /Demo simulation/)
  assert.match(html, /Demo route progress · 50%/)
  assert.match(html, /Stop demo tracking/)
  assert.match(html, /Shipment quantity/)
  assert.match(html, /Activity timeline/)
  assert.match(html, /Dispatched/)
  assert.doesNotMatch(html, /Create transfer|Live update/)
})

test('labels actual readings by source, and exposes receipt only when the shipment arrives', () => {
  for (const [mode, label] of [['LIVE', 'Live update'], ['MANUAL', 'Manual location update']]) {
    const html = render({ selectedShipmentId: shipment.id, shipment: { ...shipment, status: 'ARRIVED',
      tracking: { mode, running: false, position: null, progress: null, updatedAt: '2026-12-05T10:20:00.000Z' },
      actions: [], canReportPosition: false, canReceive: true, inTransitQuantity: '4', dispatchedQuantity: '16.5',
      receivedQuantity: '10.5', receivedDamagedQuantity: '2',
    } })
    assert.ok(html.includes(label))
    assert.match(html, /Confirm receipt/)
    assert.match(html, /Damaged received/)
    assert.match(html, /4 kg still in transit/)
    assert.doesNotMatch(html, /Demo simulation|Demo route progress|Update location/)
  }
})

test('driver dashboard exposes start and GPS only for the corresponding assigned shipment state', () => {
  const callbacks = { busy: false, tracking: false, onStart() {}, onEnable() {}, onPause() {} }
  const renderDriver = (state) => renderToStaticMarkup(createElement(DriverTrip, {
    ...callbacks, trip: { ...shipment, ...state, tracking: { mode: 'NONE', position: null, progress: null } },
  }))
  const ready = renderDriver({ status: 'READY_TO_DISPATCH', canStartTrip: true, canTrack: false })
  assert.match(ready, /Start trip/)
  assert.doesNotMatch(ready, /Enable GPS sharing|Confirm receipt/)
  const active = renderDriver({ canStartTrip: false, canTrack: true, remainingDistanceKm: 1 })
  assert.match(active, /Enable GPS sharing/)
  assert.ok(active.includes(`${(1).toLocaleString()} km`))
  assert.doesNotMatch(active, /Start trip|Confirm receipt/)
})

test('partially received preserves prior milestones and completes Delivered only on final receipt', () => {
  const partial = { ...shipment, status: 'PARTIALLY_RECEIVED', actions: [], canReceive: true,
    tracking: { mode: 'MANUAL', position: null, progress: null, updatedAt: null } }
  const html = render({ shipment: partial, selectedShipmentId: partial.id })
  for (const label of ['Planned', 'Loading', 'In transit', 'Arrived'])
    assert.ok(html.includes(`<li data-reached="true">${label}</li>`), label)
  assert.match(html, /data-reached="true" aria-current="step">Partially received/)
  assert.match(html, /data-reached="false">Delivered/)
  const delivered = render({ shipment: { ...partial, status: 'COMPLETED', canReceive: false }, selectedShipmentId: partial.id })
  assert.match(delivered, /data-reached="true" aria-current="step">Delivered/)
})

test('off-route map and metrics label live and planned ETAs independently', () => {
  const row = { ...shipment, estimatedArrivalAt: '2026-12-05T10:32:00.000Z', plannedArrivalAt: '2026-12-05T10:15:00.000Z',
    remainingDistanceKm: 8.4, remainingSeconds: 625, estimateBasis: 'LIVE_ROAD',
    tracking: { mode: 'LIVE', position: null, progress: null, updatedAt: '2026-12-05T10:20:00.000Z', routeMatch: 'OFF_ROUTE' } }
  const live = render({ shipment: row, selectedShipmentId: row.id })
  assert.match(live, /Off the planned route. Estimates use a new road route./)
  assert.match(live, /Planned ETA/)
  assert.match(live, /Live ETA/)
  assert.ok(live.includes(`${(8.4).toLocaleString()} km`))
  const unavailable = render({ shipment: { ...row, estimatedArrivalAt: null, estimateBasis: null,
    remainingDistanceKm: null, remainingSeconds: null }, selectedShipmentId: row.id })
  assert.match(unavailable, /Current road estimates are unavailable./)
  assert.match(unavailable, /Live ETA<\/dt><dd>Unavailable/)
})

test('driver-only sessions leave managerial routes, hide their links and preserve notification inbox access', () => {
  const verified = ['driver']
  assert.equal(routing('/', '', verified).redirect, '/driver')
  const blocked = routing('/transfer-logistics/item', '?shipment=private', verified, true)
  assert.equal(blocked.permitted, false)
  assert.deepEqual(blocked.links.map(link => link.href), ['/driver'])
  assert.equal(blocked.redirect, '/driver')
  assert.equal(routing('/projects', '?notifications=1', verified).redirect, '/driver?notifications=1')
  const delivery = routing('/driver', '?shipment=assigned', verified, true)
  assert.equal(delivery.permitted, true)
  assert.equal(delivery.redirect, undefined)
})

test('scoped and mixed-role sessions keep authorized deep links and avoid redirect loops', () => {
  const mixed = ['driver', 'approvals', 'location-map']
  assert.equal(routing('/approvals/requests/request', '', mixed).permitted, true)
  assert.equal(routing('/projects/map', '', mixed).permitted, true)
  assert.equal(routing('/projects/project', '', mixed).permitted, false)
  assert.equal(routing('/projects/project', '', mixed).redirect, undefined)
  assert.equal(routing('/projects/project', '', mixed, true).redirect, '/approvals')
  assert.equal(routing('/inventory', '', []).redirect, undefined)
  assert.equal(routing('/material-demand', '', ['material-demand']).permitted, true)
})

test('the shared entry point shows sign-in and mounts no workspace for an expired session', () => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: { getItem: () => JSON.stringify({ accessToken: 'fixture', name: 'Previous user', expiresAt: 1 }) },
  })
  try {
    const html = renderToStaticMarkup(createElement(WorkspaceEntry))
    assert.match(html, /Sign in to ReBuild/)
    assert.doesNotMatch(html, /Previous user|Material Demand|Transfer logistics|Assigned deliveries/)
  } finally {
    if (prior) Object.defineProperty(globalThis, 'sessionStorage', prior)
    else Reflect.deleteProperty(globalThis, 'sessionStorage')
  }
})
