import assert from 'node:assert/strict'
import test from 'node:test'
import {
  approvalLink,
  approvalStatus,
  isApprovalResult,
  stockApprovalMessage,
} from '../src/pages/Approvals/approval-outcome.ts'
import {
  requestActions,
  stageProgress,
  validateWorkflow,
} from '../src/pages/Approvals/approval-model.ts'

const pending = {
  outcome: 'APPROVAL_REQUEST',
  approvalRequestId: 'request-id',
  status: 'PENDING',
  executionStatus: 'PENDING',
  failureReason: null,
}

test('inventory distinguishes immediate records, pending approval and executed requests', () => {
  assert.equal(
    isApprovalResult({ id: 'stock-movement', movementType: 'ADJUSTMENT' }),
    false,
  )
  assert.equal(isApprovalResult(pending), true)
  assert.equal(
    stockApprovalMessage(pending, 'Adjustment'),
    'Adjustment submitted for approval. Stock balances are unchanged.',
  )
  assert.match(
    stockApprovalMessage(pending, 'Reconciliation'),
    /^Reconciliation submitted/,
  )
  assert.equal(
    approvalLink(pending.approvalRequestId),
    '/approvals/requests/request-id',
  )
  const executed = {
    ...pending,
    status: 'APPROVED',
    executionStatus: 'EXECUTED',
  }
  assert.equal(approvalStatus(executed), 'Approved and executed')
  assert.equal(
    stockApprovalMessage(executed, 'Adjustment'),
    'Adjustment approved and executed.',
  )
})

test('blocked execution displays the exact safe reason without reporting a stock update', () => {
  const blocked = {
    ...pending,
    status: 'APPROVED',
    executionStatus: 'BLOCKED',
    failureReason: 'Stock changed after submission. Submit a new request.',
  }
  assert.match(approvalStatus(blocked), /execution blocked/)
  assert.equal(
    stockApprovalMessage(blocked, 'Adjustment'),
    'Adjustment could not be executed. Stock changed after submission. Submit a new request.',
  )
})

test('the workflow builder requires active stage permissions and positive integer counts', () => {
  const step = {
    name: 'Review',
    requiredPermissionId: 'approved-code',
    minimumApprovals: 2,
    isRequired: true,
  }
  assert.equal(
    validateWorkflow('Adjustment workflow', [step], ['approved-code']),
    undefined,
  )
  assert.match(
    validateWorkflow(' ', [step], ['approved-code']),
    /workflow name/,
  )
  assert.match(
    validateWorkflow('Workflow', [step], []),
    /active approval permission/,
  )
  assert.match(
    validateWorkflow(
      'Workflow',
      [{ ...step, minimumApprovals: 0 }],
      ['approved-code'],
    ),
    /positive whole/,
  )
})

test('the timeline reports distinct approval progress and actions respect step capabilities', () => {
  const allowed = { canDecide: true, canSkip: true, canCancel: true }
  assert.equal(stageProgress(1, 2), '1 of 2 approvals')
  assert.deepEqual(requestActions(allowed, { isRequired: true }), [
    'APPROVED',
    'REJECTED',
    'CANCELLED',
  ])
  assert.deepEqual(
    requestActions(
      { ...allowed, canDecide: false, canCancel: false },
      { isRequired: false },
    ),
    ['SKIPPED'],
  )
  assert.deepEqual(
    requestActions({ canDecide: false, canSkip: false, canCancel: false }),
    [],
  )
})
