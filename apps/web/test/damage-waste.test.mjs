import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

let vite, model, Overview, DamageCaseView
before(async () => {
  vite = await createServer({ configFile: false, cacheDir: 'node_modules/.vite-damage-render',
    server: { middlewareMode: true, hmr: false, ws: false }, esbuild: { jsx: 'automatic' } })
  model = await vite.ssrLoadModule('/src/pages/DamageWaste/damage-model.ts')
  ;({ Overview } = await vite.ssrLoadModule('/src/pages/DamageWaste/DamageWorkspace.tsx'))
  ;({ DamageCaseView } = await vite.ssrLoadModule('/src/pages/DamageWaste/DamageCase.tsx'))
})
after(async () => { await vite?.close() })

const access = { session: { accessToken: 'render-fixture', name: 'QA technician', expiresAt: Date.now() + 60_000 }, expire() {} }
const render = (component, props) => renderToStaticMarkup(createElement(component, props))

test('validates decimal inputs at the database limit and shows a reservation warning for usable stock', () => {
  assert.equal(model.quantityValid('999999999999999.999', '999999999999999.998'), false)
  assert.equal(model.quantityValid('0.125', '0.125'), true)
  assert.equal(model.quantityValid('0', '10'), false)
  assert.equal(model.quantityValid('1.0001', '5'), false)
  assert.equal(model.mayAffectCommitments('30', '20', 'USABLE'), true)
  assert.equal(model.mayAffectCommitments('30', '20', 'DAMAGED'), false)
})

test('uses singular count units and preserves exact quantities and measurement symbols', () => {
  assert.equal(model.amount('1', 'pieces'), '1 piece')
  assert.equal(model.amount('1.000', 'pieces'), '1.000 piece')
  assert.equal(model.amount('1.001', 'pieces'), '1.001 pieces')
  assert.equal(model.amount('0', 'piece'), '0 pieces')
  assert.equal(model.amount('1', 'kg'), '1 kg')
})

test('renders real response shapes with separate units and unavailable diversion', () => {
  const units = [
    { unit: 'kg', reported: '20', recovered: '13', restricted: '0', recycled: '4', disposed: '3', remaining: '0', quarantined: '0', damaged: '0', diversion: '85.00' },
    { unit: 'pieces', reported: '3', recovered: '0', restricted: '0', recycled: '0', disposed: '0', remaining: '3', quarantined: '3', damaged: '0', diversion: null },
  ]
  const html = render(Overview, { data: { metrics: { open: 1, awaiting: 1, units, finances: [] }, alerts: [] }, openAlerts() {} })
  assert.match(html, /85\.00% diversion/)
  assert.match(html, /20 kg reported/)
  assert.match(html, /3 pieces reported/)
  assert.match(html, /Diversion unavailable/)
  assert.match(html, /No operational alerts/)
})

test('renders technical exclusions, unavailable estimates, approval and lifecycle with scoped actions', () => {
  const detail = {
    id: 'report', code: 'DMG-QA', material: 'Reinforcing steel', batchCode: 'B1', unit: 'kg',
    reason: 'STORAGE_DAMAGE', status: 'ASSESSED', reportedQuantity: '20', assessedQuantity: '20', remaining: '20', heldQuantity: '20',
    reportedAt: '2026-12-06T10:00:00Z', reportedBy: { firstName: 'QA', lastName: 'Operator' },
    balances: { usableQuantity: '80', quarantinedQuantity: '20', damagedQuantity: '0' },
    evidence: [], impacts: [], movements: [], managed: true,
    capabilities: { propose: true, completeWaste: false },
    assessments: [{
      id: 'assessment', assessedQuantity: '20', available: '16', condition: 'RECYCLABLE',
      assessedAt: '2026-12-06T11:00:00Z', findings: 'Segregate for recycling.', permittedOperations: ['RECYCLING'],
      eligibleOptions: ['RECYCLING'], materialRecoverys: [],
      wasteRecords: [{ id: 'waste', wasteType: 'RECYCLING', quantity: '4', status: 'APPROVED',
        estimatedCost: null, actualCost: null, currency: 'ILS', approvalRequest: { id: 'approval', status: 'APPROVED' } }],
      decisionRuns: [{ currency: 'ILS', quantity: '16', eligibilityCurrent: true, result: { recommended: [], options: [
        { option: 'REPAIR', excluded: 'Incompatible with the assessed condition', explanation: 'Incompatible with the assessed condition', missing: [] },
        { option: 'RECYCLING', explanation: 'Expected proceeds minus handling cost', cost: '4', value: null, net: null, quantity: '16', missing: ['estimated benefit'] },
      ] } }],
    }],
    timeline: [{ id: 'event', type: 'QUARANTINED', actor: { firstName: 'QA', lastName: 'Operator' }, quantity: '20', occurredAt: '2026-12-06T10:00:00Z' }],
  }
  const html = render(DamageCaseView, { detail, access, save() {}, onSaved() {}, busy: false })
  assert.match(html, /Technical assessments/)
  assert.match(html, /Incompatible with the assessed condition/)
  assert.match(html, /Missing estimated benefit/)
  assert.match(html, /\/approvals\/requests\/approval/)
  assert.match(html, /Stock moved to quarantine · 20 kg/)
  assert.doesNotMatch(html, /Confirm physical removal|Start inspection/)
  const executor = render(DamageCaseView, { detail: { ...detail, capabilities: { completeWaste: true } },
    access, save() {}, onSaved() {}, busy: true })
  assert.match(executor, /disabled="">Confirm physical removal/)

  const assessment = detail.assessments[0]
  const verificationOnly = render(DamageCaseView, {
    detail: { ...detail, assessments: [{
      ...assessment,
      condition: 'RECOVERABLE',
      restrictions: 'Final technical verification required before return to stock.',
      eligibleOptions: ['REPAIR', 'REPROCESS', 'RECYCLING'],
      decisionRuns: [{ ...assessment.decisionRuns[0], eligibilityCurrent: false }],
    }] },
    access, save() {}, onSaved() {}, busy: false,
  })
  assert.match(verificationOnly, /Run a fresh comparison/)
  assert.match(verificationOnly, /name="REPAIR\.cost"/)
  assert.match(verificationOnly, /name="REPROCESS\.cost"/)
  assert.doesNotMatch(verificationOnly, /Incompatible with the assessed condition/)
})
