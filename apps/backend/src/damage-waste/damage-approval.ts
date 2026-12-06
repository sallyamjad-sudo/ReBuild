import { ConflictException, NotFoundException } from '@nestjs/common';
import type { AuthorizationService } from '../auth/authorization.service.js';
import {
  submitApproval,
  transitionApproval,
  requestInclude,
  type ApprovalAction,
} from '../approvals/approval-engine.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import { assertProjectOperations } from '../projects/project-policy.js';
import { damagePermissions as p } from './damage-rules.js';
import {
  damageEvent,
  damageStockInclude,
  notifyDamage,
  stockScope,
} from './damage-stock.js';

export const wasteApprovalInclude = {
  inventoryStock: { include: damageStockInclude },
  damageAssessment: { include: { damageReport: true } },
} satisfies Prisma.WasteRecordInclude;

type Waste = Prisma.WasteRecordGetPayload<{
  include: typeof wasteApprovalInclude;
}>;
type Request = Prisma.ApprovalRequestGetPayload<{
  include: typeof requestInclude;
}>;

export function verifiedWaste(request: Request, waste: Waste | null) {
  const report = waste?.damageAssessment?.damageReport;
  if (
    request.operationType !== 'DAMAGE_DISPOSAL' ||
    !waste ||
    !report ||
    request.operationId !== waste.id ||
    waste.approvalRequestId !== request.id ||
    report.inventoryStockId !== waste.inventoryStockId ||
    request.requestedById !== waste.recordedById ||
    request.workflow.companyId !== report.companyId ||
    !report.sourceCondition
  )
    throw new NotFoundException('Approval request not found');
  const scope = stockScope(waste.inventoryStock);
  if (scope.companyId !== report.companyId)
    throw new NotFoundException('Approval request not found');
  return { waste, scope, report };
}

async function notifyWasteApprovers(
  tx: Prisma.TransactionClient,
  notifications: NotificationsService,
  scope: ReturnType<typeof stockScope>,
  approval: {
    id: string;
    requestedById: string;
    currentStepOrder: number | null;
  },
) {
  if (!approval.currentStepOrder) return;
  const step = await tx.approvalStepInstance.findFirst({
    where: {
      approvalRequestId: approval.id,
      stepOrder: approval.currentStepOrder,
      status: 'ACTIVE',
    },
    select: { permissionCode: true },
  });
  if (!step?.permissionCode) return;
  const ids = await notifications.recipients(
    tx,
    [scope],
    ['approval.request.decide', step.permissionCode],
  );
  await notifications.enqueue(tx, {
    companyId: scope.companyId,
    eventType: 'DAMAGE_WASTE_APPROVAL',
    eventKey: approval.id + ':stage:' + approval.currentStepOrder,
    resourceType: 'APPROVAL',
    resourceId: approval.id,
    recipientIds: ids.filter((id) => id !== approval.requestedById),
  });
}

export async function requestWasteApproval(
  tx: Prisma.TransactionClient,
  notifications: NotificationsService,
  waste: Waste,
) {
  const scope = stockScope(waste.inventoryStock);
  const request = await submitApproval(
    tx,
    {
      type: 'DAMAGE_DISPOSAL',
      id: waste.id,
      requesterId: waste.recordedById,
      scopes: [scope],
    },
    {
      locationId: waste.inventoryStock.locationId,
      inventoryStockId: waste.inventoryStockId,
      quantity: waste.quantity,
      reason: waste.reason,
      kind: waste.wasteType,
    },
    () => {},
  );
  if (!request)
    throw new ConflictException(
      'Activate a Damage Disposal approval workflow before proposing waste',
    );
  await tx.wasteRecord.update({
    where: { id: waste.id },
    data: { approvalRequestId: request.id },
  });
  await notifyWasteApprovers(tx, notifications, scope, request);
  return request;
}

export async function actOnWasteApproval(
  tx: Prisma.TransactionClient,
  auth: AuthorizationService,
  notifications: NotificationsService,
  request: Request,
  source: Waste | null,
  actor: string,
  action: ApprovalAction,
) {
  const { waste, scope, report } = verifiedWaste(request, source);
  if (waste.status !== 'PENDING_APPROVAL')
    throw new ConflictException('Waste is no longer pending approval');
  const result = await transitionApproval(
    tx,
    auth,
    request,
    {
      type: 'DAMAGE_DISPOSAL',
      id: waste.id,
      requesterId: waste.recordedById,
      scopes: [scope],
    },
    {
      prepare: async () => {
        await auth.assertPermissions(
          waste.recordedById,
          [p.read, p.propose],
          scope,
          tx,
        );
        await assertProjectOperations(tx, [scope.projectId], 'settle');
        if (
          report.status !== 'ASSESSED' &&
          report.status !== 'UNDER_INSPECTION'
        )
          throw new ConflictException(
            'The damage report is no longer open for this operation',
          );
        return () => Promise.resolve({});
      },
      close: () => Promise.resolve(),
    },
    actor,
    action,
  );
  if (result.currentStepOrder !== null) {
    await notifyWasteApprovers(tx, notifications, scope, result);
    return result;
  }
  const approved =
    result.status === 'APPROVED' && result.executionStatus === 'EXECUTED';
  await tx.wasteRecord.update({
    where: { id: waste.id },
    data: { status: approved ? 'APPROVED' : 'CANCELLED' },
  });
  await damageEvent(
    tx,
    report.id,
    actor,
    approved ? 'WASTE_APPROVED' : 'WASTE_APPROVAL_CLOSED',
    {
      operationId: waste.id,
      quantity: waste.quantity,
      details: {
        approvalRequestId: request.id,
        status: result.status,
        executionStatus: result.executionStatus,
      },
    },
  );
  await notifyDamage(
    notifications,
    tx,
    scope,
    report.id,
    'DAMAGE_APPROVAL_RESULT',
    request.id,
    [p.propose],
  );
  return result;
}
