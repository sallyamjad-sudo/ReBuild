import test from 'node:test'
import assert from 'node:assert/strict'
import { exactQuantity, modeLabel, resultLabel, resultState } from '../src/pages/MaterialMatching/matching-model.ts'

test('matching preserves quantity strings at the full supported precision', () => {
  assert.equal(exactQuantity('999999999999999.999', 'kg'), '999999999999999.999 kg')
  assert.equal(exactQuantity('0.001', 'kg'), '0.001 kg')
})

test('labels the actual mode and all coverage outcomes', () => {
  assert.equal(modeLabel('AI_ASSISTED'), 'AI-Assisted Matching')
  assert.equal(modeLabel('STANDARD'), 'Standard Matching')
  assert.deepEqual(Object.values(resultLabel), ['Full match', 'Partial match', 'No match', 'Demand already covered'])
})

test('distinguishes preview, active, expired, and confirmed results', () => {
  const expiry = '2026-12-04T12:00:00Z'
  const now = Date.parse(expiry)
  assert.equal(resultState({ id: null, expiresAt: null }, now), 'Preview')
  assert.equal(resultState({ id: 'result', expiresAt: expiry }, now - 1), 'Active')
  assert.equal(resultState({ id: 'result', expiresAt: expiry }, now), 'Expired')
  assert.equal(resultState({ id: 'result', expiresAt: expiry, matchConfirmation: { id: 'hold' } }, now), 'Confirmed')
})
