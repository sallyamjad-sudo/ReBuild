import { ForbiddenException } from '@nestjs/common';
import type {
  AuthorizationService,
  PermissionScope,
} from '../auth/authorization.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { NotificationsService } from '../notifications/notifications.service.js';

export const logisticsPermissions = {
  driver: 'transfer.drive',
  demo: 'transfer.demo',
  receive: 'transfer.receive',
  read: 'reservation.read',
  plan: 'reservation.create',
  execute: 'stock_movement.create',
} as const;

export async function mayDrive(
  auth: AuthorizationService,
  tx: Prisma.TransactionClient,
  userId: string,
  scopes: PermissionScope[],
) {
  const grants = await auth.grants(
    userId,
    [logisticsPermissions.driver],
    tx,
    scopes[0].companyId,
  );
  return scopes.every((scope) =>
    grants.some((grant) => auth.applies(grant, scope)),
  );
}

export async function assertDriver(
  auth: AuthorizationService,
  tx: Prisma.TransactionClient,
  userId: string,
  scopes: PermissionScope[],
) {
  if (!(await mayDrive(auth, tx, userId, scopes)))
    throw new ForbiddenException(
      'Driver authorization is required within both shipment scopes',
    );
}

export async function notifyApprovers(
  notifications: NotificationsService,
  tx: Prisma.TransactionClient,
  scopes: PermissionScope[],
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
  const approvers = await notifications.recipients(tx, scopes, [
    'approval.request.decide',
    step.permissionCode,
  ]);
  await notifications.enqueue(tx, {
    companyId: scopes[0].companyId,
    eventType: 'TRANSFER_APPROVAL_REQUESTED',
    eventKey: approval.id + ':stage:' + approval.currentStepOrder,
    resourceType: 'APPROVAL',
    resourceId: approval.id,
    recipientIds: approvers.filter((id) => id !== approval.requestedById),
  });
}
