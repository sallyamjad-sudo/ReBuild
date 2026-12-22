import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decimalDifference } from '../src/pages/Inventory/inventory-decimals.ts'

test('reconciliation displays exact signed differences across decimal scales', () => {
  assert.equal(decimalDifference('0.3', '0.1'), '0.200')
  assert.equal(decimalDifference('0', '5.101'), '-5.101')
  assert.equal(decimalDifference('5.1', '5.100'), '0.000')
  assert.equal(decimalDifference('0', '-0.002'), '0.002')
})

test('reconciliation retains thousandths at the database quantity limit', () => {
  assert.equal(
    decimalDifference('999999999999999.999', '999999999999999.998'),
    '0.001',
  )
})
