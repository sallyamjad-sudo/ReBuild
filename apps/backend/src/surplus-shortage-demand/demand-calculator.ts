
import { Prisma } from '../generated/prisma/client.js';

export type DemandStatus =
  | 'OPEN'
  | 'PARTIALLY_FULFILLED'
  | 'FULFILLED'
  | 'CANCELLED';

export type DemandInput = {
  requiredQuantity: Prisma.Decimal;
  fulfilledQuantity: Prisma.Decimal;
  status: DemandStatus;
};

export function calculateRemainingDemand(
  demand: DemandInput,
): Prisma.Decimal {
  if (
    demand.status === 'FULFILLED' ||
    demand.status === 'CANCELLED'
  ) {
    return new Prisma.Decimal(0);
  }

  const remaining = demand.requiredQuantity.minus(
    demand.fulfilledQuantity,
  );

  return Prisma.Decimal.max(0, remaining);
}
