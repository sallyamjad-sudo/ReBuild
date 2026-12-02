import type { Prisma } from '../generated/prisma/client.js';

const auditFields = {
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
  MaterialBatch: [
    'id',
    'materialId',
    'supplierId',
    'batchCode',
    'receivedAt',
    'manufacturedAt',
    'expiresAt',
  ],
} as const;

export function auditProject(
  tx: Prisma.TransactionClient,
  data: {
    companyId: string;
    projectId?: string | null;
    actorUserId: string;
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
