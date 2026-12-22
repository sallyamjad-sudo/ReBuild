
import { describe, expect, it } from 'vitest';
import { Prisma } from '../generated/prisma/client.js';
import { calculateSurplusShortage } from './surplus-shortage-calculator.js';

const decimal = (value: number | string) => new Prisma.Decimal(value);

describe('calculateSurplusShortage', () => {
  it('calculates surplus when stock exceeds demand and safety stock', () => {
    const result = calculateSurplusShortage({
      availableQuantity: decimal(100),
      projectedDemand: decimal(70),
      safetyStock: decimal(10),
    });

    expect(result.surplusQuantity.toString()).toBe('20');
    expect(result.shortageQuantity.toString()).toBe('0');
  });

  it('calculates shortage when stock is insufficient', () => {
    const result = calculateSurplusShortage({
      availableQuantity: decimal(50),
      projectedDemand: decimal(70),
      safetyStock: decimal(10),
    });

    expect(result.surplusQuantity.toString()).toBe('0');
    expect(result.shortageQuantity.toString()).toBe('30');
  });

  it('returns zero surplus and shortage when stock exactly covers requirements', () => {
    const result = calculateSurplusShortage({
      availableQuantity: decimal(80),
      projectedDemand: decimal(70),
      safetyStock: decimal(10),
    });

    expect(result.surplusQuantity.toString()).toBe('0');
    expect(result.shortageQuantity.toString()).toBe('0');
  });

  it('handles zero quantities', () => {
    const result = calculateSurplusShortage({
      availableQuantity: decimal(0),
      projectedDemand: decimal(0),
      safetyStock: decimal(0),
    });

    expect(result.surplusQuantity.toString()).toBe('0');
    expect(result.shortageQuantity.toString()).toBe('0');
  });

  it('preserves decimal precision', () => {
    const result = calculateSurplusShortage({
      availableQuantity: decimal('10.75'),
      projectedDemand: decimal('5.25'),
      safetyStock: decimal('1.10'),
    });

    expect(result.surplusQuantity.toString()).toBe('4.4');
    expect(result.shortageQuantity.toString()).toBe('0');
  });

  it('rejects negative quantities', () => {
    expect(() =>
      calculateSurplusShortage({
        availableQuantity: decimal(-1),
        projectedDemand: decimal(10),
        safetyStock: decimal(2),
      }),
    ).toThrow('Quantities cannot be negative');
  });
});
