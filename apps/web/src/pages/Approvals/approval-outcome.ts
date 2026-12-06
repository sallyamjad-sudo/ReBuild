export type ApprovalResult = {
  operationType?: 'TRANSFER' | 'DAMAGE_DISPOSAL'
  outcome: 'APPROVAL_REQUEST'
  approvalRequestId: string
  status: 'PENDING' | 'IN_PROGRESS' | 'REJECTED' | 'CANCELLED' | 'APPROVED'
  executionStatus: 'PENDING' | 'ABANDONED' | 'BLOCKED' | 'EXECUTED' | null
  failureReason: string | null
}

export function approvalLink(id: string) {
  return '/approvals/requests/' + encodeURIComponent(id)
}

export function isApprovalResult(result: unknown): result is ApprovalResult {
  return (
    !!result &&
    typeof result === 'object' &&
    'outcome' in result &&
    result.outcome === 'APPROVAL_REQUEST' &&
    'approvalRequestId' in result &&
    typeof result.approvalRequestId === 'string'
  )
}

export function approvalStatus(
  result: Pick<ApprovalResult, 'status' | 'executionStatus'>,
) {
  if (result.status === 'APPROVED') {
    if (result.executionStatus === 'EXECUTED') return 'Approved and executed'
    if (result.executionStatus === 'BLOCKED')
      return 'Approved · execution blocked'
    return 'Approved · awaiting execution'
  }
  if (result.status === 'PENDING') return 'Pending approval'
  if (result.status === 'IN_PROGRESS') return 'Approval in progress'
  return result.status === 'CANCELLED' ? 'Cancelled' : 'Rejected'
}

export function stockApprovalMessage(
  result: ApprovalResult,
  operation: 'Adjustment' | 'Reconciliation',
) {
  if (result.executionStatus === 'BLOCKED')
    return `${operation} could not be executed. ${result.failureReason ?? 'Open the approval request for details.'}`
  if (result.executionStatus === 'EXECUTED')
    return `${operation} approved and executed.`
  if (result.status === 'REJECTED' || result.status === 'CANCELLED')
    return `${operation} ${result.status.toLowerCase()}. No stock changes were made by this request.`
  if (result.status === 'APPROVED')
    return `${operation} approved and awaiting execution.`
  return `${operation} submitted for approval. Stock balances are unchanged.`
}
