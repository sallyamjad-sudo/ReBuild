import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

let vite
let views
let ItemEditor
let ApiError
before(async () => {
  vite = await createServer({ configFile: false, cacheDir: 'node_modules/.vite-matching-render',
    server: { middlewareMode: true, hmr: false },
    esbuild: { jsx: 'automatic' } })
  views = await vite.ssrLoadModule('/src/pages/MaterialMatching/MatchingResults.tsx')
  ItemEditor = (await vite.ssrLoadModule('/src/pages/MaterialMatching/ItemEditor.tsx')).default
  ApiError = (await vite.ssrLoadModule('/src/pages/Projects/api.ts')).ApiError
})
after(async () => {
  await vite?.close()
})

const render = (component, props) => renderToStaticMarkup(createElement(component, props))
const access = { session: { accessToken: 'render-fixture', name: 'Tester', expiresAt: Date.now() + 60_000 }, expire() {} }
const item = { id: 'item', materialId: 'rebar', requestedQuantity: '15.125', unit: 'kg', singleBatchOnly: false }
const result = { id: 'result', status: 'PARTIAL_MATCH', algorithmVersion: '2.0.0',
  requestedQuantity: '15.125', proposedCoveredQuantity: '12.125', remainingQuantity: '3', matchCandidates: [],
  metadata: { actualMode: 'STANDARD', requestedMode: 'AI_ASSISTED', fallbackReason: 'Local model unavailable',
    originalRequestedQuantity: '20.125', alreadyCoveredQuantity: '5', coveragePercentage: 80.17 },
}

test('renders mode controls according to matching capability', () => {
  const requester = render(views.default, { access, item, capabilities: ['material_matching.run'] })
  assert.match(requester, /Standard Matching/)
  assert.match(requester, /AI-Assisted Matching/)
  assert.match(requester, /Compare modes/)
  const viewer = render(views.default, { access, item, capabilities: ['material_matching.read'] })
  assert.doesNotMatch(viewer, /Run matching|Compare modes/)
  assert.match(viewer, /Result history/)
})

test('renders typed technical controls from the selected catalog category', () => {
  const material = { id: 'rebar', code: 'RB', name: 'Rebar', baseUnit: 'kg',
    materialAttributeValues: [{ attributeId: 'diameter', value: 16 }],
    category: { categoryAttributes: [
      { isHardConstraint: true, attribute: { id: 'diameter', name: 'Diameter', dataType: 'NUMBER', unit: 'mm' } },
      { isHardConstraint: false, attribute: { id: 'finish', name: 'Finish', dataType: 'ENUM', enumOptions: ['bare', 'coated'] } },
    ] },
  }
  const draft = { ...item, technicalRequirements: { version: 1, attributes: [
    { attributeId: 'diameter', operator: 'range', min: 16, max: 18 },
    { attributeId: 'finish', operator: 'in', values: ['coated'] },
  ] } }
  const html = render(ItemEditor, { access, path: '/draft/items', item: draft, materials: [material], saved() {}, cancel() {} })
  assert.match(html, /Diameter \(mm\)/)
  assert.match(html, /Mandatory catalog specification/)
  assert.match(html, /Between \(inclusive\)/)
  assert.match(html, /Allowed options/)
  assert.match(html, /coated/)
  assert.match(html, /15\.125/)
})

test('shows actual fallback, exact quantities and advisory policy independently', () => {
  const coverage = render(views.Coverage, { result, unit: 'kg' })
  assert.match(coverage, /Standard Matching/)
  assert.match(coverage, /Standard fallback/)
  assert.match(coverage, /20\.125 kg/)
  const advisory = { materialId: 'other', name: 'Alternative', code: 'ALT', classification: 'PERMITTED_ALTERNATIVE',
    reason: 'Exact-material reservations required', policyReference: 'Test policy', technicalChecks: [], semanticCosine: 0.525 }
  const alternative = render(views.Advisories, { result: { ...result, advisoryAlternatives: [advisory] } })
  assert.match(alternative, /Test policy/)
  assert.match(alternative, /0\.5250/)
  assert.doesNotMatch(alternative, /proposed|Confirm/)
})

test('shows unavailable distance and only calculated semantic evidence in explanations', () => {
  const candidate = { rank: 1, eligibleQuantity: '12.125', proposedQuantity: '12.125', matchScore: '72',
    explanation: { batchCode: 'TEST', mandatoryTechnicalPassed: true, distanceKm: null,
      scoreBreakdown: { technical: 30, quantity: 7.5, semantic: 0 } },
  }
  const html = render(views.CandidateDetails, { candidate, unit: 'kg' })
  assert.match(html, /Mandatory technical validation/)
  assert.match(html, /Straight-line distance · Unavailable/)
  assert.match(html, /12\.125 kg/)
  assert.doesNotMatch(html, /Semantic cosine similarity/)
})

const confirmationControls = { state: 'Active', busy: false, pending: false, unit: 'kg', onConfirm() {}, onRerun() {} }

test('shows the HTTP 409 next to confirmation and offers a fresh run', () => {
  const error = new ApiError(409, 'A proposed stock is no longer eligible or available. Run matching again.')
  const html = render(views.ConfirmationControls, { ...confirmationControls, error })
  assert.match(html, /aria-label="Reservation confirmation"/)
  assert.match(html, /<button[^>]*disabled[^>]*>Confirm proposed reservations<\/button>/)
  assert.match(html, /<button type="button">Run matching again<\/button>/)
  assert.match(html, /role="alert">Confirmation failed\. A proposed stock is no longer eligible or available\. Run matching again\./)
})

test('disables confirmation while submitting and announces the created reservation', () => {
  const pending = render(views.ConfirmationControls, { ...confirmationControls, busy: true, pending: true })
  assert.match(pending, /<button[^>]*disabled[^>]*>Confirming reservations…<\/button>/)
  const complete = render(views.ConfirmationControls, { ...confirmationControls, state: 'Confirmed',
    confirmation: { id: 'confirmation', reservations: [{ id: 'reservation', quantity: '20', projectAllocationId: null }] } })
  assert.match(complete, /role="status"><p>Reservations created successfully\.<\/p>/)
  assert.match(complete, /20 kg/)
  assert.doesNotMatch(complete, /Confirm proposed reservations/)
})

test('keeps retryable errors local and respects who can rerun an expired result', () => {
  const retryable = render(views.ConfirmationControls, { ...confirmationControls, error: new ApiError(500, 'Temporary failure') })
  assert.match(retryable, /<button type="button">Confirm proposed reservations<\/button>/)
  assert.match(retryable, /role="alert">Confirmation failed\. Temporary failure/)
  const expired = render(views.ConfirmationControls, { ...confirmationControls, state: 'Expired', onRerun: undefined })
  assert.match(expired, /This matching result has expired/)
  assert.match(expired, /Ask a user with matching access/)
  assert.doesNotMatch(expired, /<button/)
})
