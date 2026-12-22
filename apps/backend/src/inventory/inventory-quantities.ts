import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';

export const conditions = ['usable', 'quarantined', 'damaged'] as const;
export type Condition = (typeof conditions)[number];
export type Balances = Record<`${Condition}Quantity`, Prisma.Decimal>;
export const zero = new Prisma.Decimal(0);
const decimalLimit = new Prisma.Decimal('999999999999999.999');
const ExactDecimal = Prisma.Decimal.clone({ precision: 40 });

export function quantity(value: unknown, name = 'quantity', allowZero = false) {
  const text =
    typeof value === 'number' || typeof value === 'string' ? String(value) : '';
  if (!/^\d{1,15}(\.\d{1,3})?$/.test(text))
    throw new BadRequestException(
      `${name} requires up to 15 integer and 3 fractional digits`,
    );
  const result = new Prisma.Decimal(text);
  if (!allowZero && result.eq(0))
    throw new BadRequestException(`${name} must be greater than zero`);
  return result;
}

export function assertBalanceFits(value: Prisma.Decimal) {
  if (value.lt(0) || value.gt(decimalLimit))
    throw new ConflictException(
      'The operation would exceed the supported stock balance',
    );
}

export function todayUtc(now = new Date()) {
  const today = new Date(now);
  today.setUTCHours(0, 0, 0, 0);
  return today;
}

export function isExpired(expiresAt?: Date | null, now = new Date()) {
  return !!expiresAt && expiresAt < todayUtc(now);
}

export function sum(values: Iterable<Prisma.Decimal>) {
  let total = new ExactDecimal(0);
  for (const value of values) total = total.plus(value);
  return total;
}

export const stockBalances = {
  usableQuantity: true,
  quarantinedQuantity: true,
  damagedQuantity: true,
} as const;

export const commitments = {
  projectAllocations: { select: { id: true, quantity: true } },
  reservations: {
    where: { status: 'ACTIVE' },
    select: { projectAllocationId: true, quantity: true },
  },
} satisfies Prisma.InventoryStockInclude;

export type StockQuantities = Balances &
  Prisma.InventoryStockGetPayload<{
    select: typeof commitments;
  }>;

// ACTIVE remains encumbered until released or expired by a persisted transition.
// Standalone holds exclude allocations, whose entire quantity is already committed.
export function freeBalance(usable: Prisma.Decimal, allocated: Prisma.Decimal, standalone: Prisma.Decimal) {
  return new ExactDecimal(usable).minus(allocated).minus(standalone);
}

export function activePlanningLocation(companyId:string) {
  const project = {companyId,status:'ACTIVE' as const};
  return {OR:[
    {warehouseId:null,site:{status:'ACTIVE',project}},
    {siteId:null,warehouse:{companyId,isActive:true,warehouseType:'PROJECT',project}},
    {siteId:null,warehouse:{companyId,isActive:true,warehouseType:'CENTRAL',projectId:null}},
  ]} satisfies Prisma.InventoryLocationWhereInput;
}

export function planningBatch(companyId: string, materialId?: string, now = new Date()) {
  return {
    materialId, isActive: true, material: { isActive: true, category: { isActive: true } },
    AND: [
      { OR: [{ ownerCompanyId: null }, { ownerCompanyId: companyId }] },
      { OR: [{ supplierId: null }, { supplier: { companyId, status: 'ACTIVE' } }] },
      { OR: [{ expiresAt: null }, { expiresAt: { gte: todayUtc(now) } }] },
    ],
  } satisfies Prisma.MaterialBatchWhereInput;
}

export function availability(stock: StockQuantities) {
  const reservedByAllocation = new Map<string, Prisma.Decimal>();
  const standalone: Prisma.Decimal[] = [];
  for (const reservation of stock.reservations) {
    const allocation = reservation.projectAllocationId;
    if (allocation)
      reservedByAllocation.set(
        allocation,
        sum([
          reservedByAllocation.get(allocation) ?? zero,
          reservation.quantity,
        ]),
      );
    else standalone.push(reservation.quantity);
  }
  const balances: Balances = {
    usableQuantity: stock.usableQuantity,
    quarantinedQuantity: stock.quarantinedQuantity,
    damagedQuantity: stock.damagedQuantity,
  };
  const allocationBalances = stock.projectAllocations.map(
    ({ id, quantity }) => {
      const reservedQuantity = reservedByAllocation.get(id) ?? zero;
      reservedByAllocation.delete(id);
      return {
        allocatedQuantity: quantity,
        reservedQuantity,
        remainingQuantity: new ExactDecimal(quantity).minus(reservedQuantity),
      };
    },
  );
  const allocatedQuantity = sum(
    stock.projectAllocations.map((record) => record.quantity),
  );
  const reservedWithoutAllocation = sum(standalone);
  const reservedQuantity = sum(
    stock.reservations.map((record) => record.quantity),
  );
  const freeQuantity = freeBalance(stock.usableQuantity, allocatedQuantity, reservedWithoutAllocation);
  const issues = [];
  if (Object.values(balances).some((value) => value.lt(0)))
    issues.push('Negative condition balance');
  if (stock.projectAllocations.some((row) => row.quantity.lt(0)))
    issues.push('Negative allocation quantity');
  if (stock.reservations.some((row) => row.quantity.lte(0)))
    issues.push('Nonpositive active reservation quantity');
  if (reservedByAllocation.size)
    issues.push('Active reservation refers to a different stock allocation');
  if (allocationBalances.some((record) => record.remainingQuantity.lt(0)))
    issues.push('Reservations exceed an allocation');
  if (freeQuantity.lt(0)) issues.push('Commitments exceed usable stock');
  return {
    ...balances,
    physicalQuantity: sum(Object.values(balances)),
    allocatedQuantity,
    reservedQuantity,
    reservedWithoutAllocation,
    freeQuantity,
    allocationBalances,
    issues,
  };
}

export function assertAdjustmentAllowed(
  stock: StockQuantities,
  balance: Balances,
) {
  for (const condition of conditions)
    assertBalanceFits(balance[`${condition}Quantity`]);
  const result = availability({ ...stock, ...balance });
  if (result.issues.length)
    throw new ConflictException(
      `The adjustment would leave inconsistent stock: ${result.issues.join(', ')}`,
    );
}

export function balanceJson(balance: Balances) {
  return {
    usableQuantity: balance.usableQuantity.toString(),
    quarantinedQuantity: balance.quarantinedQuantity.toString(),
    damagedQuantity: balance.damagedQuantity.toString(),
  };
}
