import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import {
  assertBalanceFits,
  availability,
  balanceJson,
  commitments,
  isExpired,
  sum,
  zero,
} from '../inventory/inventory-quantities.js';
import { assertBatchCanEnterCompany } from '../material-batches/material-batch-scope.js';
import {
  matchingItemRelations,
  type MatchingItem,
} from '../material-matching/matching-eligibility.js';
import { compileRequirements } from '../material-matching/technical-requirements.js';
import { auditProject } from '../projects/project-audit.js';
import {
  locationAcceptsActivity,
  ownerProjectId,
} from '../projects/project-policy.js';
import { openTransferStatuses } from './logistics-tracking.js';

export const logisticsLocation = {
  site: {
    include: {
      project: {
        select: { id: true, companyId: true, name: true, status: true },
      },
    },
  },
  warehouse: {
    include: {
      project: {
        select: { id: true, companyId: true, name: true, status: true },
      },
    },
  },
} satisfies Prisma.InventoryLocationInclude;

const transferStock = {
  ...commitments,
  projectAllocations: true,
  location: { include: logisticsLocation },
  batch: {
    include: { supplier: { select: { companyId: true, status: true } } },
  },
} satisfies Prisma.InventoryStockInclude;

export const reservationDetails = {
  inventoryStock: { include: transferStock },
  transferItems: {
    where: { transfer: { status: { in: [...openTransferStatuses] } } },
    select: { transferId: true },
  },
} satisfies Prisma.ReservationInclude;

type Reservation = Prisma.ReservationGetPayload<{
  include: typeof reservationDetails;
}>;
export type Location = Prisma.InventoryLocationGetPayload<{
  include: typeof logisticsLocation;
}>;

export function openRequest(item: MatchingItem) {
  return (
    item.request.status === 'SUBMITTED' ||
    item.request.status === 'PARTIALLY_FULFILLED'
  );
}

export function compatibleMaterial(item: MatchingItem) {
  if (
    !item.material.isActive ||
    !item.material.category.isActive ||
    item.unit !== item.material.baseUnit
  )
    return false;
  try {
    return compileRequirements(
      item.technicalRequirements,
      item.material,
    ).evaluate(item.material).compatible;
  } catch (error) {
    if (error instanceof BadRequestException) return false;
    throw error;
  }
}

export function dispatchBlocker(
  reservation: Reservation,
  item: MatchingItem,
  destination: Location | null,
  compatible: boolean,
  now: Date,
  ownTransferId?: string,
) {
  const { batch, location, projectAllocations } = reservation.inventoryStock;
  const sourceProject = location.site?.project ?? location.warehouse?.project;
  const allocatedTo = projectAllocations.find(
    (row) => row.id === reservation.projectAllocationId,
  );
  if (!openRequest(item)) return 'Material request is closed';
  if (!destination || !locationAcceptsActivity(destination))
    return 'Destination inventory location is unavailable';
  if (!sourceProject) return 'Source must belong to a project';
  if (
    sourceProject.status !== 'ACTIVE' ||
    destination.site?.project.status !== 'ACTIVE'
  )
    return 'Both projects must be active';
  if (destination.id === location.id)
    return 'Stock is already at the destination';
  if (!locationAcceptsActivity(location)) return 'Source location is inactive';
  if (
    reservation.status !== 'ACTIVE' ||
    (reservation.expiresAt && reservation.expiresAt <= now)
  )
    return 'Reservation is no longer active';
  if (
    reservation.transferItems.some((line) => line.transferId !== ownTransferId)
  )
    return 'Reservation already has an open transfer';
  if (!compatible || batch.materialId !== item.materialId)
    return 'Mandatory material specifications do not match';
  if (
    !batch.isActive ||
    isExpired(batch.expiresAt, now) ||
    (item.request.requiredByDate &&
      batch.expiresAt &&
      batch.expiresAt < item.request.requiredByDate)
  )
    return 'Batch is inactive or expires too early';
  if (
    (batch.ownerCompanyId && batch.ownerCompanyId !== item.request.companyId) ||
    (batch.supplier &&
      (batch.supplier.companyId !== item.request.companyId ||
        batch.supplier.status !== 'ACTIVE'))
  )
    return 'Batch ownership or supplier is unavailable';
  if (
    (reservation.projectAllocationId &&
      allocatedTo?.projectId !== item.request.projectId) ||
    reservation.quantity.lte(0) ||
    availability(reservation.inventoryStock).issues.length
  )
    return 'Source stock commitments need review';
  return null;
}

export async function protectsUrgentDemand(
  tx: Prisma.TransactionClient,
  item: MatchingItem,
  source: Location,
  now: Date,
) {
  const projectId = ownerProjectId(source);
  if (!projectId) return false;
  const urgent = await tx.materialRequestItem.findMany({
    where: {
      materialId: item.materialId,
      request: {
        id: { not: item.requestId },
        companyId: item.request.companyId,
        projectId,
        ...(source.siteId ? { siteId: source.siteId } : {}),
        priority: 'URGENT',
        status: { in: ['SUBMITTED', 'PARTIALLY_FULFILLED'] },
      },
    },
    select: {
      requestedQuantity: true,
      reservations: {
        where: {
          OR: [
            { status: { in: ['CONSUMED', 'IN_TRANSIT'] } },
            {
              status: 'ACTIVE',
              OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
            },
          ],
        },
        select: { quantity: true },
      },
    },
  });
  const unmet = sum(
    urgent.map((row) => {
      const remaining = row.requestedQuantity.minus(
        sum(row.reservations.map((hold) => hold.quantity)),
      );
      return remaining.gt(0) ? remaining : zero;
    }),
  );
  if (unmet.isZero()) return false;
  const stocks = await tx.inventoryStock.findMany({
    where: {
      locationId: source.id,
      batch: { materialId: item.materialId, isActive: true },
    },
    include: transferStock,
  });
  const spare = sum(
    stocks.flatMap((stock) => {
      if (
        isExpired(stock.batch.expiresAt, now) ||
        (stock.batch.ownerCompanyId &&
          stock.batch.ownerCompanyId !== source.companyId) ||
        (stock.batch.supplier &&
          (stock.batch.supplier.companyId !== source.companyId ||
            stock.batch.supplier.status !== 'ACTIVE'))
      )
        return [];
      const available = availability(stock);
      if (available.issues.length) return [];
      return [
        available.freeQuantity,
        ...available.allocationBalances.flatMap((balance, i) =>
          stock.projectAllocations[i].projectId === projectId
            ? [balance.remainingQuantity]
            : [],
        ),
      ];
    }),
  );
  return spare.lt(unmet);
}

function holdFields(reservation: Reservation) {
  const {
    requestItemId,
    inventoryStockId,
    projectAllocationId,
    reservedById,
    reservedAt,
    expiresAt,
    matchConfirmationId,
  } = reservation;
  return {
    requestItemId,
    inventoryStockId,
    projectAllocationId,
    reservedById,
    reservedAt,
    expiresAt,
    matchConfirmationId,
  };
}

async function recordMovement(
  tx: Prisma.TransactionClient,
  actor: string,
  transferId: string,
  batchId: string,
  location: Location,
  quantity: Prisma.Decimal,
  condition: 'usable' | 'damaged' | 'quarantined',
  direction: 'OUT' | 'IN',
  before: Parameters<typeof balanceJson>[0] | null,
  after: Parameters<typeof balanceJson>[0],
  reason: string,
) {
  const movement = await tx.stockMovement.create({
    data: {
      movementType: 'TRANSFER',
      batchId,
      referenceId: transferId,
      quantity,
      condition,
      sourceLocationId: direction === 'OUT' ? location.id : null,
      destinationLocationId: direction === 'IN' ? location.id : null,
      performedById: actor,
      reason,
    },
  });
  await auditProject(tx, {
    companyId: location.companyId,
    projectId: ownerProjectId(location),
    actorUserId: actor,
    entityType: 'StockMovement',
    entityId: movement.id,
    action: 'STOCK_TRANSFER_' + direction,
    before: { balances: before ? balanceJson(before) : null },
    after: { ...movement, balances: balanceJson(after) },
  });
}

export async function dispatchReservedStock(
  tx: Prisma.TransactionClient,
  actor: string,
  transferId: string,
  reservation: Reservation,
  amount: Prisma.Decimal,
) {
  const stock = reservation.inventoryStock;
  if (
    reservation.status !== 'ACTIVE' ||
    amount.lte(0) ||
    amount.gt(reservation.quantity) ||
    availability(stock).issues.length
  )
    throw new ConflictException(
      'The shipment is no longer backed by reserved stock',
    );
  await assertBatchCanEnterCompany(tx, stock.batch, stock.location.companyId);
  const next = stock.usableQuantity.minus(amount);
  assertBalanceFits(next);
  if (reservation.projectAllocationId) {
    const allocation = stock.projectAllocations.find(
      (row) => row.id === reservation.projectAllocationId,
    );
    if (!allocation || allocation.quantity.lt(amount))
      throw new ConflictException('Source project allocation is insufficient');
    await tx.projectAllocation.update({
      where: { id: allocation.id },
      data: { quantity: { decrement: amount } },
    });
  }
  const remainder = reservation.quantity.minus(amount);
  if (remainder.gt(0)) {
    await tx.reservation.create({
      data: {
        ...holdFields(reservation),
        quantity: remainder,
        status: 'ACTIVE',
      },
    });
  }
  await tx.reservation.update({
    where: { id: reservation.id },
    data: { status: 'IN_TRANSIT', quantity: amount },
  });
  await tx.inventoryStock.update({
    where: { id: stock.id },
    data: { usableQuantity: next },
  });
  await recordMovement(
    tx,
    actor,
    transferId,
    stock.batchId,
    stock.location,
    amount,
    'usable',
    'OUT',
    stock,
    { ...stock, usableQuantity: next },
    'Reserved stock dispatched',
  );
}

export async function receiveTransitStock(
  tx: Prisma.TransactionClient,
  actor: string,
  transferId: string,
  reservation: Reservation,
  destination: Location,
  amounts: { usable: Prisma.Decimal; damaged: Prisma.Decimal },
  remaining: Prisma.Decimal,
  now: Date,
  notes?: string | null,
) {
  const stock = reservation.inventoryStock;
  const total = amounts.usable.plus(amounts.damaged);
  if (
    reservation.status !== 'IN_TRANSIT' ||
    !reservation.quantity.eq(remaining) ||
    total.lte(0) ||
    total.gt(remaining)
  )
    throw new ConflictException(
      'Receipt exceeds the quantity still in transit',
    );
  const quarantined =
    isExpired(stock.batch.expiresAt, now) || !stock.batch.isActive
      ? amounts.usable
      : zero;
  const usable = amounts.usable.minus(quarantined);
  const received = [
    ['usable', usable],
    ['damaged', amounts.damaged],
    ['quarantined', quarantined],
  ] as const;
  for (const [condition, amount] of received) {
    if (amount.isZero()) continue;
    const field = (condition + 'Quantity') as
      'usableQuantity' | 'damagedQuantity' | 'quarantinedQuantity';
    const where = {
      batchId_locationId: {
        batchId: stock.batchId,
        locationId: destination.id,
      },
    };
    const before = await tx.inventoryStock.findUnique({ where });
    const next = (before?.[field] ?? zero).plus(amount);
    assertBalanceFits(next);
    const after = await tx.inventoryStock.upsert({
      where,
      create: {
        batchId: stock.batchId,
        locationId: destination.id,
        [field]: next,
      },
      update: { [field]: next },
    });
    await recordMovement(
      tx,
      actor,
      transferId,
      stock.batchId,
      destination,
      amount,
      condition,
      'IN',
      before,
      after,
      notes ?? 'Transfer receipt confirmed',
    );
  }
  const outstanding = remaining.minus(total);
  const unusable = total.minus(usable);
  const portions = [
    { quantity: outstanding, status: 'IN_TRANSIT' },
    { quantity: usable, status: 'CONSUMED' },
    { quantity: unusable, status: 'CANCELLED' },
  ] as const;
  const [original, ...splits] = portions.filter((portion) =>
    portion.quantity.gt(0),
  );
  await tx.reservation.update({
    where: { id: reservation.id },
    data: {
      ...original,
      releasedAt: original.status === 'CANCELLED' ? now : undefined,
    },
  });
  for (const portion of splits) {
    await tx.reservation.create({
      data: {
        ...holdFields(reservation),
        ...portion,
        releasedAt: portion.status === 'CANCELLED' ? now : undefined,
      },
    });
  }
  return { usable, damaged: amounts.damaged, quarantined, outstanding };
}
export async function updateRequestFulfillment(
  tx: Prisma.TransactionClient,
  item: MatchingItem,
  actor: string,
  acceptedQuantity: Prisma.Decimal,
) {
  const rows = await tx.materialRequestItem.findMany({
    where: { requestId: item.requestId },
    select: {
      requestedQuantity: true,
      reservations: {
        where: { status: 'CONSUMED' },
        select: { quantity: true },
      },
    },
  });
  const fulfilledItems = rows.filter((row) =>
    sum(row.reservations.map((hold) => hold.quantity)).gte(
      row.requestedQuantity,
    ),
  ).length;
  const status =
    rows.length === fulfilledItems ? 'FULFILLED' : 'PARTIALLY_FULFILLED';
  if (openRequest(item) && item.request.status !== status) {
    const updated = await tx.materialRequest.update({
      where: { id: item.requestId },
      data: { status },
    });
    await auditProject(tx, {
      companyId: updated.companyId,
      projectId: updated.projectId,
      actorUserId: actor,
      entityType: 'MaterialRequest',
      entityId: updated.id,
      action: 'MATERIAL_REQUEST_FULFILLMENT_UPDATED',
      before: item.request,
      after: { ...updated, fulfilledItems },
    });
  }
  let remaining = acceptedQuantity;
  const demands = await tx.materialDemand.findMany({
    where: { requestItemId: item.id, status: { not: 'CANCELLED' } },
    orderBy: { id: 'asc' },
  });
  for (const demand of demands) {
    if (remaining.lte(0)) break;
    const accepted = Prisma.Decimal.min(
      remaining,
      demand.requiredQuantity.minus(demand.fulfilledQuantity),
    );
    if (accepted.lte(0)) continue;
    const fulfilledQuantity = demand.fulfilledQuantity.plus(accepted);
    await tx.materialDemand.update({
      where: { id: demand.id },
      data: {
        fulfilledQuantity,
        status: fulfilledQuantity.eq(demand.requiredQuantity)
          ? 'FULFILLED'
          : 'PARTIALLY_FULFILLED',
      },
    });
    remaining = remaining.minus(accepted);
  }
  if (remaining.gt(0) && demands.length)
    throw new ConflictException('Transfer receipt exceeds linked demand');
}

export const transferLineDetails = {
  reservation: {
    include: {
      ...reservationDetails,
      requestItem: { include: matchingItemRelations },
    },
  },
} satisfies Prisma.TransferItemInclude;
