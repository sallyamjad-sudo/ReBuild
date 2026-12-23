import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
let vite, api, model, Results, routing
const id = '12345678-1234-4234-8234-123456789012'
const scope = { companyId: id, projectId: id, siteId: id }
before(async () => {
  vite = await createServer({
    configFile: false,
    cacheDir: 'node_modules/.vite-planning-test',
    server: { middlewareMode: true, hmr: false, ws: false },
  })
  const load = (path) => vite.ssrLoadModule('/src/pages/' + path)
  model = await load('Planning/contracts.ts')
  Results = (await load('Planning/Results.tsx')).Results
  routing = (await load('Projects/workspace-routing.ts')).workspaceRouting
  api = (await load('Projects/api.ts')).api
})
after(async () => vite?.close())
const grant = (code) => ({ companyId: id, code })
const actions = (area, ...codes) => model.actions(area, codes.map(grant), scope)
const render = (area, value) =>
  renderToStaticMarkup(createElement(Results, { area, value }))
test('all planning routes use the shared guard and deep links retain their destination', () => {
  for (const key of Object.keys(model.areas)) {
    assert.equal(routing('/' + key, '', []).permitted, false)
    assert.equal(routing('/' + key, '', [key]).permitted, true)
  }
  for (const key of ['traceability', 'procurement'])
    assert.equal(routing('/' + key, '?notifications=1', [key]).current.key, key)
})
test('revoked, expired, foreign company and site grants do not authorize assessment', () => {
  const g = grant('surplus_shortage.create')
  for (const grants of [
    [],
    [{ ...g, expiresAt: '2020-01-01' }],
    [{ ...g, companyId: 'foreign' }],
    [{ ...g, siteId: 'other' }],
  ])
    assert.deepEqual(model.actions('assessments', grants, scope), [])
})
test('shared client rejects expired credentials and surfaces server conflicts', async (t) => {
  const fetch = t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(JSON.stringify({ message: 'Unallocated demand' }), {
        status: 409,
      }),
  )
  await assert.rejects(api('/projects', { expiresAt: 1 }), { status: 401 })
  assert.equal(fetch.mock.callCount(), 0)
  await assert.rejects(
    api('/api', { expiresAt: Date.now() + 100000, accessToken: 'fixture' }),
    { status: 409, message: 'Unallocated demand' },
  )
  assert.equal(
    fetch.mock.calls[0].arguments[1].headers.get('Authorization'),
    'Bearer fixture',
  )
})
test('location path is validated, days are numeric, decimal stock remains exact', () => {
  const [a] = actions('assessments', 'surplus_shortage.create')
  const data = {
    materialId: id,
    locationId: id,
    safetyStock: '15.001',
    planningHorizonDays: '0',
    assessmentDate: '2026-12-01',
  }
  const req = model.requestFor(a, scope, data)
  assert.equal(req.path, '/surplus-shortage/locations/' + id + '/assessments')
  assert.deepEqual(JSON.parse(req.body), {
    materialId: id,
    safetyStock: '15.001',
    planningHorizonDays: 0,
    assessmentDate: '2026-12-01',
  })
  assert.throws(() =>
    model.requestFor(a, scope, { ...data, locationId: '../other' }),
  )
})
test('simulations send overrides only to What-If without operational actions', () => {
  const list = actions(
    'what-if',
    'optimization.run',
    'material_matching.confirm',
  )
  assert.equal(list.length, 1)
  const req = model.requestFor(list[0], scope, {
    requestItemId: id,
    name: 'Rush',
    requiredQuantity: '2.015',
    currencyCode: 'ILS',
  })
  assert.equal(
    req.path,
    '/material-request-items/' + id + '/what-if-simulations',
  )
  assert.deepEqual(JSON.parse(req.body).scenarios, [
    { name: 'Rush', overrides: { requiredQuantity: '2.015' } },
  ])
  assert.match(render('what-if', {}), /no reservations/)
})
test('advisory results show exact money and cannot authorize confirmation', () => {
  assert.equal(
    actions('optimization', 'optimization.run', 'optimization.read').some((a) =>
      a.path.includes('confirm'),
    ),
    false,
  )
  assert.match(
    render('optimization', {
      plans: [{ category: 'MIXED', totalCost: '123456789.10' }],
      currencyCode: 'ILS',
    }),
    /123456789.10 ILS/,
  )
})
test('approval carries active step and cannot be issued by a read grant', () => {
  assert.equal(
    actions('procurement', 'procurement.read').some(
      (a) => a.status === 'APPROVED',
    ),
    false,
  )
  const a = actions('procurement', 'procurement.approve').find(
    (a) => a.status === 'APPROVED',
  )
  const req = model.requestFor(a, scope, { requestId: id, stepId: id })
  assert.equal(req.method, 'PATCH')
  assert.deepEqual(JSON.parse(req.body), { status: 'APPROVED', stepId: id })
})
test('project scoped procurement order permission exposes order preparation only in its project', () => {
  const grants = [{ ...grant('procurement.order'), projectId: scope.projectId }]
  assert.ok(
    model.actions('procurement', grants, scope).some(
      (action) => action.title === 'Prepare order',
    ),
  )
  assert.equal(
    model.actions('procurement', grants, { ...scope, projectId: 'other-project' }).some(
      (action) => action.title === 'Prepare order',
    ),
    false,
  )
})
test('receipt requires all grants and retains retry identity and separate conditions', () => {
  assert.deepEqual(actions('procurement', 'procurement.receive'), [])
  const [a] = actions(
    'procurement',
    'procurement.receive',
    'inventory_stock.create',
    'stock_movement.create',
  )
  const data = {
    orderId: id,
    batchId: id,
    locationId: id,
    requestKey: id,
    usable: '1.001',
    damaged: '0',
    quarantined: '0',
  }
  const req = model.requestFor(a, scope, data)
  assert.deepEqual(req, model.requestFor(a, scope, data))
  assert.equal(JSON.parse(req.body).requestKey, id)
  assert.equal(JSON.parse(req.body).usable, '1.001')
  assert.throws(() => model.requestFor(a, scope, { ...data, usable: '0' }))
})
test('BOQ keeps lines separate and document targets are restricted', () => {
  const a = actions('procurement', 'boq.write')[0]
  assert.equal(
    JSON.parse(
      model.requestFor(a, scope, { title: 'BOQ' }, [
        { itemCode: 'A' },
        { itemCode: 'B' },
      ]).body,
    ).items.length,
    2,
  )
  assert.throws(() =>
    model.requestFor(actions('procurement', 'documents.read')[0], scope, {
      target: '../x',
      targetId: id,
    }),
  )
})
test('supplier comparison requires company grant and filters private fields', () => {
  assert.equal(
    model.actions(
      'suppliers',
      [{ ...grant('supplier-intelligence.read'), projectId: id }],
      scope,
    ).length,
    1,
  )
  assert.match(
    model.requestFor(
      actions('suppliers', 'supplier-intelligence.read')[0],
      scope,
      { materialId: id },
    ).path,
    /supplier-intelligence\/compare$/,
  )
  assert.doesNotMatch(
    render('suppliers', { email: 'private@company', phone: 'secret' }),
    /private@company|secret/,
  )
})
test('evidence labels preserve unavailable savings and material units', () => {
  const output = render('analytics', {
    estimatedSavings: null,
    values: [{ name: 'Steel', unit: 'kg', value: '2.000' }],
  })
  assert.match(output, /Unavailable/)
  assert.match(output, /2.000 kg/)
})
test('insufficient history is not a confidence estimate', () => {
  const output = render('predictive', { status: 'INSUFFICIENT_DATA' })
  assert.match(output, /Insufficient data/)
  assert.doesNotMatch(output, /%/)
})

test('renders quoted cost as evidence without implying a quality score', () => {
  const page = render('suppliers', {
    material: { baseUnit: 'kg' },
    requiredQuantity: '10',
    currencyCode: 'SAR',
    candidates: [{ id, name: 'A', coverage: 'COMPARABLE', evidenceCount: 1 }],
    ranking: [{ supplierId: id, total: '12.005' }],
  })
  assert.match(page, /12.005 SAR/)
  assert.doesNotMatch(page, /reliability score/i)
})
test('labels non-comparable simulations without creating a cost saving', () => {
  const page = render('what-if', {
    baseline: { currencyCode: 'ILS', recommendedCategory: 'TRANSFER' },
    scenarios: [
      {
        name: 'Higher demand',
        result: { recommendedCategory: null },
        comparison: {
          cost: { comparable: false, reason: 'NO_PLAN', absolute: null },
        },
      },
    ],
  })
  assert.match(page, /Higher demand/)
  assert.match(page, /NO_PLAN/)
  assert.doesNotMatch(page, /null ILS/)
})
test('forecast distinguishes missing demand history from measured zero', () => {
  const page = render('predictive', {
    materials: [
      {
        material: { id, name: 'Steel', baseUnit: 't' },
        currentAvailableQuantity: '0',
        demand: { status: 'INSUFFICIENT_DATA' },
        consumption: { quantity: '0.3' },
      },
    ],
  })
  assert.match(page, /Available now: 0/)
  assert.match(page, /Demand estimate: Insufficient data/)
  assert.match(page, /Consumption estimate: 0.3/)
})
test('live material demand queries the selected project and company', () => {
  const [action] = actions('material-demand', 'material_requests.read')
  assert.equal(
    model.requestFor(action, scope, {}).path,
    '/material-requests?companyId=' + id + '&projectId=' + id,
  )
})
