
import { describe, expect, it } from 'vitest';
import { Prisma } from '../generated/prisma/client.js';
import { calculateRemainingDemand } from './demand-calculator.js';

describe('calculateRemainingDemand', () => {
  it('calculates full demand for an open request', () => {
    const result = calculateRemainingDemand({
      requiredQuantity: new Prisma.Decimal(100),
      fulfilledQuantity: new Prisma.Decimal(0),
      status: 'OPEN',
    });

    expect(result.toString()).toBe('100');
  });

  it('calculates remaining demand for a partial request', () => {
    const result = calculateRemainingDemand({
      requiredQuantity: new Prisma.Decimal(100),
      fulfilledQuantity: new Prisma.Decimal(40),
      status: 'PARTIALLY_FULFILLED',
    });

    expect(result.toString()).toBe('60');
  });

  it('returns zero for a fulfilled request', () => {
    const result = calculateRemainingDemand({
      requiredQuantity: new Prisma.Decimal(100),
      fulfilledQuantity: new Prisma.Decimal(100),
      status: 'FULFILLED',
    });

    expect(result.toString()).toBe('0');
  });

  it('returns zero for a cancelled request', () => {
    const result = calculateRemainingDemand({
      requiredQuantity: new Prisma.Decimal(100),
      fulfilledQuantity: new Prisma.Decimal(0),
      status: 'CANCELLED',
    });

    expect(result.toString()).toBe('0');
  });

  it('never returns negative demand', () => {
    const result = calculateRemainingDemand({
      requiredQuantity: new Prisma.Decimal(100),
      fulfilledQuantity: new Prisma.Decimal(120),
      status: 'PARTIALLY_FULFILLED',
    });

    expect(result.toString()).toBe('0');
  });

  it('preserves decimal quantity precision', () => {
    const result = calculateRemainingDemand({
      requiredQuantity: new Prisma.Decimal('10.750'),
      fulfilledQuantity: new Prisma.Decimal('3.125'),
      status: 'PARTIALLY_FULFILLED',
    });

    expect(result.toString()).toBe('7.625');
  });
});
