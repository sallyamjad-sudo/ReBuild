import { describe, expect, it } from 'vitest';
import { Prisma } from '../generated/prisma/client.js';
import { csvCell } from './inventory-read.service.js';
import {
  assertAdjustmentAllowed,
  availability,
  isExpired,
  quantity,
  sum,
} from './inventory-quantities.js';
import { straightLineKm } from './inventory-scope.js';

const d = (value: string) => new Prisma.Decimal(value);

describe('Inventory quantities', () => {
  const stock = {
    usableQuantity: d('0.3'),
    damagedQuantity: d('0.022'),
    quarantinedQuantity: d('0.123'),
    projectAllocations: [{ id: 'allocation', quantity: d('0.125') }],
    reservations: [
      { projectAllocationId: 'allocation', quantity: d('0.025') },
      { projectAllocationId: null, quantity: d('0.015') },
    ],
  };

  it('keeps physical, free, reserved, and allocation remainder distinct', () => {
    const result = availability(stock);
    expect(result.physicalQuantity.toString()).toBe('0.445');
    expect(result.freeQuantity.toString()).toBe('0.16');
    expect(result.reservedQuantity.toString()).toBe('0.04');
    expect(result.allocationBalances[0].remainingQuantity.toString()).toBe(
      '0.1',
    );
    expect(result.issues).toEqual([]);
  });

  it('exposes negative and inconsistent balances, preventing invalid adjustments', () => {
    const invalid = {
      ...stock,
      usableQuantity: d('0.1'),
      quarantinedQuantity: d('-0.1'),
    };
    const result = availability(invalid);
    expect(result.freeQuantity.toString()).toBe('-0.04');
    expect(result.issues).toHaveLength(2);
    expect(() => assertAdjustmentAllowed(stock, invalid)).toThrow();
    const crossStock = availability({
      ...stock,
      reservations: [{ projectAllocationId: 'elsewhere', quantity: d('0.01') }],
    });
    expect(crossStock.issues).toContain(
      'Active reservation refers to a different stock allocation',
    );
    expect(
      availability({
        ...stock,
        reservations: [
          { projectAllocationId: 'allocation', quantity: d('0.2') },
        ],
      }).issues,
    ).toContain('Reservations exceed an allocation');
  });

  it('validates numeric boundaries and sums beyond Decimal(18,3) precisely', () => {
    const largest = quantity('999999999999999.999');
    expect(
      sum(Array.from({ length: 1000 }, () => largest))
        .plus(d('0.001'))
        .toString(),
    ).toBe('999999999999999999.001');
    for (const input of [
      '1000000000000000',
      '0.0001',
      '-1',
      '1e3',
      '0',
      {},
      [],
    ])
      expect(() => quantity(input)).toThrow();
  });

  it('expires a batch only after the UTC expiry date', () => {
    const expiry = new Date('2026-12-03T00:00:00Z');
    expect(isExpired(expiry, new Date('2026-12-03T23:59:59Z'))).toBe(false);
    expect(isExpired(expiry, new Date('2026-12-04T00:00:00Z'))).toBe(true);
    expect(isExpired(null)).toBe(false);
  });

  it('calculates straight-line distance over the antimeridian', () => {
    expect(
      straightLineKm(
        { latitude: 0, longitude: 179 },
        { latitude: 0, longitude: -179 },
      ),
    ).toBeCloseTo(222.39, 2);
  });

  it('protects spreadsheet formula prefixes and escapes CSV quotes', () => {
    for (const value of [
      '=1+1',
      '  +1+1',
      '@A1',
      '-A1',
      '\tplain',
      '\rplain',
      '\nplain',
    ])
      expect(csvCell(value)).toBe(`"'${value}"`);
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
  });
});
