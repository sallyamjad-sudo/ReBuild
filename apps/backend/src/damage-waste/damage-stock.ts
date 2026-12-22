import { ConflictException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type {
  AuthorizationService,
  PermissionScope,
} from '../auth/authorization.service.js';
import {
  Prisma,
  type DamageStockCondition,
} from '../generated/prisma/client.js';
import {
  locationScopeRelations,
  inventoryLocationScope,
} from '../inventory-locations/inventory-location-scope.js';
import {
  assertBalanceFits,
  availability,
  balanceJson,
  sum,
  zero,
  type Balances,
  type Condition,
} from '../inventory/inventory-quantities.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import { auditProject } from '../projects/project-audit.js';
import { damagePermissions as p, defaults } from './damage-rules.js';

export const damageStockInclude = {
  location: { include: locationScopeRelations },
  batch: {
    include: { material: { include: { category: true } }, supplier: true },
  },
} satisfies Prisma.InventoryStockInclude;

export type DamageStock = Prisma.InventoryStockGetPayload<{
  include: typeof damageStockInclude;
}>;

export function stockScope(stock: DamageStock) {
  const scope = inventoryLocationScope(stock.location);
  if (
    (stock.batch.ownerCompanyId &&
      stock.batch.ownerCompanyId !== scope.companyId) ||
    (stock.batch.supplier && stock.batch.supplier.companyId !== scope.companyId)
  )
    throw new ConflictException(
      'The batch does not belong to this inventory company',
    );
  return scope;
}

export const affectedField = {
  QUARANTINED: 'quarantinedQuantity',
  DAMAGED: 'damagedQuantity',
} as const;

export const newReportCode = () =>
  'DMG-' + randomBytes(6).toString('hex').toUpperCase();

export async function heldByCondition(
  tx: Prisma.TransactionClient,
  inventoryStockId: string,
) {
  const rows = await tx.damageReport.groupBy({
    by: ['sourceCondition'],
    where: { inventoryStockId, sourceCondition: { not: null } },
    _sum: { heldQuantity: true },
  });
  return {
    quarantinedQuantity:
      rows.find((row) => row.sourceCondition === 'QUARANTINED')?._sum
        .heldQuantity ?? zero,
    damagedQuantity:
      rows.find((row) => row.sourceCondition === 'DAMAGED')?._sum
        .heldQuantity ?? zero,
  };
}

export async function assertDamageFloor(
  tx: Prisma.TransactionClient,
  stockId: string,
  target: Balances,
) {
  const held = await heldByCondition(tx, stockId);
  if (
    target.quarantinedQuantity.lt(held.quarantinedQuantity) ||
    target.damagedQuantity.lt(held.damagedQuantity)
  )
    throw new ConflictException(
      'This adjustment would consume inventory held for a damage case',
    );
}

export async function lockDamageStock(
  tx: Prisma.TransactionClient,
  stock: Pick<DamageStock, 'id' | 'updatedAt'>,
) {
  // A tuple write forces stale serializable snapshots to retry even when only allocations change.
  await tx.inventoryStock.update({
    where: { id: stock.id },
    data: { updatedAt: stock.updatedAt },
    select: { id: true },
  });
}

export async function damageMovement(
  tx: Prisma.TransactionClient,
  stock: DamageStock,
  actor: string,
  referenceId: string,
  amount: Prisma.Decimal,
  source: Condition,
  destination?: Condition,
) {
  const target = balanceJson(stock);
  const sourceField = `${source}Quantity` as const;
  const sourceAfter = stock[sourceField].minus(amount);
  assertBalanceFits(sourceAfter);
  target[sourceField] = sourceAfter.toString();
  if (destination) {
    const field = `${destination}Quantity` as const;
    const after = stock[field].plus(amount);
    assertBalanceFits(after);
    target[field] = after.toString();
  }
  await tx.inventoryStock.update({ where: { id: stock.id }, data: target });
  const ids: string[] = [];
  const movement = async (condition: Condition, outbound: boolean) => {
    const row = await tx.stockMovement.create({
      data: {
        batchId: stock.batchId,
        quantity: amount,
        referenceId,
        performedById: actor,
        condition,
        movementType: destination ? 'ADJUSTMENT' : 'DISPOSAL',
        sourceLocationId: outbound ? stock.locationId : null,
        destinationLocationId: outbound ? null : stock.locationId,
        reason: destination
          ? 'Damage condition change'
          : 'Confirmed damage waste removal',
      },
    });
    ids.push(row.id);
    await auditProject(tx, {
      ...stockScope(stock),
      actorUserId: actor,
      entityId: row.id,
      entityType: 'StockMovement',
      action: destination ? 'STOCK_ADJUSTMENT' : 'STOCK_DISPOSAL',
      before: { balances: balanceJson(stock) },
      after: { ...row, balances: target },
    });
  };
  await movement(source, true);
  if (destination) await movement(destination, false);
  return ids;
}

export async function damageEvent(
  tx: Prisma.TransactionClient,
  reportId: string,
  actorId: string,
  type: string,
  detail: {
    quantity?: Prisma.Decimal;
    operationId?: string;
    details?: Prisma.InputJsonValue;
  } = {},
) {
  const previous = await tx.damageEvent.findFirst({
    where: { reportId },
    orderBy: { occurredAt: 'desc' },
    select: { occurredAt: true },
  });
  const occurredAt = new Date(
    Math.max(Date.now(), previous ? +previous.occurredAt + 1 : 0),
  );
  return tx.damageEvent.create({
    data: { reportId, actorId, type, occurredAt, ...detail },
  });
}

export async function notifyDamage(
  notifications: NotificationsService,
  tx: Prisma.TransactionClient,
  scope: PermissionScope,
  reportId: string,
  eventType: string,
  eventKey: string,
  permissions: readonly string[],
) {
  const recipientIds = await notifications.recipients(
    tx,
    [scope],
    [p.read, ...permissions],
  );
  await notifications.enqueue(tx, {
    companyId: scope.companyId,
    eventType,
    eventKey: reportId + ':' + eventKey,
    resourceType: 'DAMAGE',
    resourceId: reportId,
    recipientIds,
  });
}

export async function reconcileDamageReservations(
  tx: Prisma.TransactionClient,
  stock: DamageStock,
  reportId: string,
  actor: string,
  usableAfter: Prisma.Decimal,
  notifications: NotificationsService,
  auth: AuthorizationService,
) {
  const [reservations, allocations] = await Promise.all([
    tx.reservation.findMany({
      where: { inventoryStockId: stock.id, status: 'ACTIVE' },
      orderBy: [{ reservedAt: 'desc' }, { id: 'desc' }],
      include: { requestItem: { include: { request: true } } },
    }),
    tx.projectAllocation.findMany({
      where: { inventoryStockId: stock.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }),
  ]);
  const current = availability({
    ...stock,
    reservations,
    projectAllocations: allocations,
  });
  if (current.issues.length)
    throw new ConflictException(
      'Review inconsistent stock commitments before reporting damage',
    );
  let shortage = Prisma.Decimal.max(
    sum([current.allocatedQuantity, current.reservedWithoutAllocation]).minus(
      usableAfter,
    ),
    zero,
  );
  if (shortage.isZero()) return;
  const scope = stockScope(stock);
  const demandPriority = { LOW: 0, NORMAL: 1, HIGH: 2, URGENT: 3 };
  reservations.sort(
    (a, b) =>
      demandPriority[a.requestItem.request.priority] -
      demandPriority[b.requestItem.request.priority],
  );
  const reduceReservation = async (
    reservation: (typeof reservations)[number],
  ) => {
    const decrease = Prisma.Decimal.min(reservation.quantity, shortage);
    if (decrease.isZero()) return zero;
    const remaining = reservation.quantity.minus(decrease);
    const after = await tx.reservation.update({
      where: { id: reservation.id },
      data: remaining.isZero()
        ? { status: 'RELEASED', releasedAt: new Date() }
        : { quantity: remaining },
    });
    shortage = shortage.minus(decrease);
    const request = reservation.requestItem.request;
    await tx.damageReservationImpact.create({
      data: {
        reportId,
        reservationId: reservation.id,
        quantity: decrease,
        previousQuantity: reservation.quantity,
      },
    });
    await auditProject(tx, {
      ...scope,
      actorUserId: actor,
      entityId: reservation.id,
      entityType: 'Reservation',
      action: 'RESERVATION_DAMAGED',
      before: reservation,
      after,
    });
    await damageEvent(tx, reportId, actor, 'RESERVATION_AFFECTED', {
      quantity: decrease,
      operationId: reservation.id,
      details: { remaining: remaining.toString() },
    });
    if (request.companyId === scope.companyId) {
      const requestScope = {
        companyId: request.companyId,
        projectId: request.projectId,
        siteId: request.siteId,
      };
      const code = 'material_requests.read';
      const projectReaders = await notifications.recipients(
        tx,
        [requestScope],
        [code, 'projects.update'],
      );
      const ownerGrants = await auth.grants(
        request.requestedById,
        [code],
        tx,
        request.companyId,
      );
      const recipientIds = [...projectReaders];
      if (ownerGrants.some((grant) => auth.applies(grant, requestScope)))
        recipientIds.push(request.requestedById);
      await notifications.enqueue(tx, {
        companyId: scope.companyId,
        eventType: 'DAMAGE_RESERVATION',
        eventKey: reportId + ':' + reservation.id,
        resourceType: 'MATERIAL_REQUEST',
        resourceId: request.id,
        requestItemId: reservation.requestItem.id,
        recipientIds,
      });
    }
    return decrease;
  };
  const reduced = new Map<string, Prisma.Decimal>();
  const allocatedReservations = new Map<string, typeof reservations>();
  for (const reservation of reservations) {
    if (!reservation.projectAllocationId) await reduceReservation(reservation);
    else {
      const entries =
        allocatedReservations.get(reservation.projectAllocationId) ?? [];
      entries.push(reservation);
      allocatedReservations.set(reservation.projectAllocationId, entries);
    }
  }
  for (const allocation of allocations) {
    const held = sum(
      (allocatedReservations.get(allocation.id) ?? []).map(
        (row) => row.quantity,
      ),
    );
    const slack = Prisma.Decimal.min(allocation.quantity.minus(held), shortage);
    reduced.set(allocation.id, slack);
    shortage = shortage.minus(slack);
  }
  for (const reservation of reservations) {
    if (!reservation.projectAllocationId || shortage.isZero()) continue;
    const decreased = await reduceReservation(reservation);
    const id = reservation.projectAllocationId;
    reduced.set(id, (reduced.get(id) ?? zero).plus(decreased));
  }
  if (!shortage.isZero())
    throw new ConflictException(
      'Could not reconcile damage with stock commitments',
    );
  for (const allocation of allocations) {
    const delta = reduced.get(allocation.id);
    if (!delta || delta.isZero()) continue;
    const after = await tx.projectAllocation.update({
      where: { id: allocation.id },
      data: { quantity: allocation.quantity.minus(delta) },
    });
    await auditProject(tx, {
      companyId: scope.companyId,
      projectId: allocation.projectId,
      actorUserId: actor,
      entityId: allocation.id,
      entityType: 'ProjectAllocation',
      action: 'PROJECT_ALLOCATION_DAMAGED',
      before: allocation,
      after,
    });
    await damageEvent(tx, reportId, actor, 'ALLOCATION_REDUCED', {
      quantity: delta,
      operationId: allocation.id,
    });
  }
}

export async function createReceiptDamage(
  tx: Prisma.TransactionClient,
  notifications: NotificationsService,
  stock: DamageStock,
  receipt: {
    id: string;
    actorUserId: string;
    damagedQuantity: Prisma.Decimal;
    receivedAt: Date;
    transferId: string;
  },
  actor = receipt.actorUserId,
) {
  const scope = stockScope(stock);
  const report = await tx.damageReport.create({
    data: {
      companyId: scope.companyId,
      inventoryStockId: stock.id,
      reportedById: actor,
      reportCode: newReportCode(),
      reportedQuantity: receipt.damagedQuantity,
      heldQuantity: receipt.damagedQuantity,
      sourceCondition: 'DAMAGED',
      reason: 'TRANSPORT_DAMAGE',
      status: 'REPORTED',
      receiptId: receipt.id,
      description: 'Physically received in damaged condition',
      reportedAt: receipt.receivedAt,
    },
  });
  await damageEvent(tx, report.id, actor, 'RECEIPT_LINKED', {
    quantity: receipt.damagedQuantity,
    operationId: receipt.id,
    details: { transferId: receipt.transferId },
  });
  await notifyDamage(
    notifications,
    tx,
    scope,
    report.id,
    'DAMAGE_REPORT',
    'report',
    [],
  );
  await notifyDamage(
    notifications,
    tx,
    scope,
    report.id,
    'DAMAGE_ASSESSMENT_REQUIRED',
    'assess',
    [p.assess],
  );
  await notifyRepeatDamage(notifications, tx, report, stock);
  return report;
}

export async function notifyRepeatDamage(
  notifications: NotificationsService,
  tx: Prisma.TransactionClient,
  report: { id: string; reportedAt: Date },
  stock: DamageStock,
) {
  const scope = stockScope(stock);
  const settings =
    (await tx.damageAlertSettings.findUnique({
      where: { companyId: scope.companyId },
    })) ?? defaults;
  const windowMs = settings.windowDays * 86_400_000;
  const since = new Date(report.reportedAt.getTime() - windowMs);
  const keyDate = Math.floor(report.reportedAt.getTime() / windowMs);
  for (const [group, filter] of [
    [
      stock.locationId + ':' + stock.batch.materialId,
      {
        locationId: stock.locationId,
        batch: { materialId: stock.batch.materialId },
      },
    ],
    [
      stock.locationId + ':' + stock.batchId,
      { locationId: stock.locationId, batchId: stock.batchId },
    ],
  ] as const) {
    const count = await tx.damageReport.count({
      where: {
        companyId: scope.companyId,
        status: { not: 'CANCELLED' },
        reportedAt: { gte: since },
        inventoryStock: filter,
      },
    });
    if (count < settings.repeatCount) continue;
    await notifications.enqueue(tx, {
      companyId: scope.companyId,
      eventType: 'DAMAGE_REPEAT_ALERT',
      eventKey: `damage-repeat:${group}:${keyDate}`,
      resourceType: 'DAMAGE',
      resourceId: report.id,
      recipientIds: await notifications.recipients(
        tx,
        [scope],
        [p.read, p.report],
      ),
    });
  }
}

export function stockCondition(value: DamageStockCondition): Condition {
  return value === 'DAMAGED' ? 'damaged' : 'quarantined';
}
