import type { Prisma } from '../generated/prisma/client.js';

const auditFields = {
  TraceabilityCode: ['companyId', 'materialBatchId', 'inventoryStockId', 'codeType', 'status', 'generatedAt', 'revokedAt', 'revokeReason', 'replacesId'],
  Reservation: ['requestItemId', 'inventoryStockId', 'projectAllocationId', 'quantity', 'status', 'releasedAt'],
  ProjectAllocation: ['inventoryStockId', 'projectId', 'quantity'],
  MatchConfirmation: ['matchResultId', 'requestItemId', 'confirmedById', 'reservedQuantity', 'reservationCount'],
  ApprovalWorkflow: [
    'id',
    'versionGroupId',
    'version',
    'previousVersionId',
    'name',
    'operationType',
    'isActive',
    'steps',
  ],
  ApprovalRequest: [
    'id',
    'workflowId',
    'operationId',
    'operationType',
    'requestedById',
    'status',
    'currentStepOrder',
    'completedAt',
    'executionStatus',
    'executedAt',
    'failureReason',
    'resolutionReason',
    'locationId',
    'inventoryStockId',
    'inspectionId',
    'originalBalances',
    'targetBalances',
    'movementIds',
    'reason',
    'kind',
    'quantity',
    'condition',
    'subtract',
  ],
  ApprovalStepInstance: [
    'approvalRequestId',
    'stepOrder',
    'status',
    'requiredApprovals',
    'activatedAt',
    'completedAt',
    'resolutionReason',
  ],
  ApprovalDecision: [
    'approvalRequestId',
    'approvalStepInstanceId',
    'decision',
    'comment',
    'decidedAt',
  ],
  Project: [
    'id',
    'companyId',
    'code',
    'name',
    'description',
    'startDate',
    'endDate',
    'status',
    'reason',
    'externalObligationsAcknowledged',
  ],
  Site: [
    'id',
    'projectId',
    'name',
    'address',
    'status',
    'latitude',
    'longitude',
  ],
  Warehouse: [
    'id',
    'companyId',
    'projectId',
    'name',
    'address',
    'warehouseType',
    'isActive',
    'latitude',
    'longitude',
  ],
  RoleAssignment: [
    'id',
    'companyMemberId',
    'roleId',
    'scopeType',
    'projectId',
    'siteId',
    'assignedById',
    'assignedAt',
    'expiresAt',
    'isActive',
  ],
  MaterialRequest: ['id', 'projectId', 'siteId', 'status', 'fulfilledItems'],
  Transfer: ['status', 'sourceLocationId', 'destinationLocationId', 'dispatchedAt', 'completedAt',
    'driverId', 'approvalRequestId', 'arrivalSource', 'usableQuantity', 'damagedQuantity', 'quarantinedQuantity', 'outstanding', 'notes'],
  MaterialBatch: [
    'id',
    'materialId',
    'supplierId',
    'batchCode',
    'receivedAt',
    'manufacturedAt',
    'expiresAt',
    'ownerCompanyId',
    'isActive',
  ],
  StockMovement: [
    'id',
    'batchId',
    'sourceLocationId',
    'destinationLocationId',
    'movementType',
    'quantity',
    'referenceId',
    'condition',
    'reason',
    'balances',
  ],
  InventoryInspection: [
    'id',
    'inventoryStockId',
    'recordedConditions',
    'observedConditions',
    'status',
    'resolution',
    'reviewedAt',
    'reason',
  ],
  InventoryStockThreshold: ['locationId', 'materialId', 'minimumQuantity'],
  InventoryStock: ['id', 'batchId', 'locationId'],
  Material: [
    'id',
    'categoryId',
    'code',
    'name',
    'baseUnit',
    'description',
    'isActive',
    'materialAttributeValues',
  ],
  MaterialCategory: ['id', 'code', 'name', 'description', 'isActive'],
  AttributeDefinition: [
    'id',
    'code',
    'name',
    'dataType',
    'unit',
    'enumOptions',
  ],
  CategoryAttribute: [
    'categoryId',
    'attributeId',
    'isRequired',
    'isHardConstraint',
  ],
} as const;

export function auditProject(
  tx: Prisma.TransactionClient,
  data: {
    companyId: string;
    projectId?: string | null;
    actorUserId: string;
    auditId?: string;
    entityType: keyof typeof auditFields;
    entityId: string;
    action: string;
    before?: Record<string, unknown>;
    after: Record<string, unknown>;
  },
) {
  const {
    projectId,
    before,
    after,
    companyId,
    actorUserId,
    entityType,
    entityId,
    action,
    auditId,
  } = data;
  const allowed = auditFields[entityType];
  const snapshot = (values: Record<string, unknown>) => {
    const safe = Object.fromEntries(
      allowed
        .filter((key) => Object.hasOwn(values, key))
        .map((key) => [key, values[key]]),
    );
    return JSON.parse(
      JSON.stringify({ ...safe, contextProjectId: projectId ?? null }),
    ) as Prisma.InputJsonObject;
  };
  return tx.auditLog.create({
    data: {
      id: auditId,
      companyId,
      actorUserId,
      entityType,
      entityId,
      action,
      previousValues: before && snapshot(before),
      newValues: snapshot(after),
      occurredAt: new Date(),
    },
  });
}
