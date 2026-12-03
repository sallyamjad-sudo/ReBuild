export type WorkflowStepInput = {
  name: string
  requiredPermissionId: string
  minimumApprovals: number
  isRequired: boolean
}

export function validateWorkflow(
  name: string,
  steps: WorkflowStepInput[],
  permissionIds: string[],
) {
  if (!name.trim()) return 'Enter a workflow name.'
  for (const [index, step] of steps.entries()) {
    if (!step.name.trim()) return `Enter a name for step ${index + 1}.`
    if (!permissionIds.includes(step.requiredPermissionId))
      return `Choose an active approval permission for step ${index + 1}.`
    if (
      !Number.isInteger(step.minimumApprovals) ||
      step.minimumApprovals < 1 ||
      step.minimumApprovals > 2147483647
    )
      return `Enter a positive whole approval count for step ${index + 1}.`
  }
}

type Capabilities = { canDecide: boolean; canSkip: boolean; canCancel: boolean }
export const actionLabels = {
  APPROVED: 'Approve',
  REJECTED: 'Reject',
  SKIPPED: 'Skip optional step',
  CANCELLED: 'Cancel request',
} as const
export type Action = keyof typeof actionLabels

export function requestActions(
  capabilities: Capabilities,
  step?: { isRequired: boolean },
) {
  const choices: Action[] = []
  if (step && capabilities.canDecide) choices.push('APPROVED', 'REJECTED')
  if (step && !step.isRequired && capabilities.canSkip) choices.push('SKIPPED')
  if (capabilities.canCancel) choices.push('CANCELLED')
  return choices
}

export function stageProgress(
  approvedCount: number,
  requiredApprovals: number,
) {
  return `${approvedCount} of ${requiredApprovals} approvals`
}
