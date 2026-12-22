
import { Prisma } from '../generated/prisma/client.js';

export type SurplusShortageInput = {
  availableQuantity: Prisma.Decimal;
  projectedDemand: Prisma.Decimal;
  safetyStock: Prisma.Decimal;
};

export type SurplusShortageResult = {
  surplusQuantity: Prisma.Decimal;
  shortageQuantity: Prisma.Decimal;
};

export function calculateSurplusShortage(
  input: SurplusShortageInput,
): SurplusShortageResult {
  const zero = new Prisma.Decimal(0);

  if (
    input.availableQuantity.lt(zero) ||
    input.projectedDemand.lt(zero) ||
    input.safetyStock.lt(zero)
  ) {
    throw new Error('Quantities cannot be negative');
  }

  const difference = input.availableQuantity
    .minus(input.projectedDemand)
    .minus(input.safetyStock);

  return {
    surplusQuantity: Prisma.Decimal.max(zero, difference),
    shortageQuantity: Prisma.Decimal.max(zero, difference.negated()),
  };
}
