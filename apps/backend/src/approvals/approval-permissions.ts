export const operationTypes = [
  'TRANSFER',
  'PROCUREMENT',
  'STOCK_ADJUSTMENT',
  'DAMAGE_DISPOSAL',
  'PROJECT_REALLOCATION',
] as const;

export type OperationType = (typeof operationTypes)[number];

export const approvalPermissions = {
  workflowRead: 'approval.workflow.read',
  workflowManage: 'approval.workflow.manage',
  read: 'approval.request.read',
  decide: 'approval.request.decide',
  cancel: 'approval.request.cancel',
  skip: 'approval.request.skip',
} as const;

export function authorityCodes(operation: OperationType) {
  const prefix = `approval.${operation.toLowerCase()}`;
  return [`${prefix}.approve`, `${prefix}.supervise`];
}

export const approvalCodes = [
  ...Object.values(approvalPermissions),
  ...operationTypes.flatMap(authorityCodes),
];
