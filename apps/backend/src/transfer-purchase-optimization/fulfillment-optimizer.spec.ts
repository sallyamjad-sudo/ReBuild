import { describe, expect, it } from 'vitest';
import { Prisma } from '../generated/prisma/client.js';
import { optimize, type Source } from './fulfillment-optimizer.js';

const decimal = (value: string | number) => new Prisma.Decimal(value);
function source(
  id: string,
  kind: Source['kind'],
  max: number,
  unit: number,
  fixed = 0,
): Source {
  return {
    id,
    kind,
    maximum: decimal(max),
    minimum: decimal(0),
    tripCapacity: decimal(10),
    unitCost: decimal(unit),
    tripCost: decimal(fixed),
    arrivalMs: 100,
    batch: id,
  };
}

describe('fulfillment optimizer', () => {
  it.each([
    ['TRANSFER', 1, 3],
    ['PURCHASE', 3, 1],
  ] as const)(
    'recommends %s when its delivered cost is lower',
    (kind, transferCost, purchaseCost) => {
      const result = optimize(
        [
          source('a', 'TRANSFER', 2, transferCost),
          source('b', 'PURCHASE', 2, purchaseCost),
        ],
        decimal(2),
        100,
        false,
      );
      expect(result.recommended?.allocations[0].source.kind).toBe(kind);
    },
  );

  it('finds the lower cost mixed allocation and accounts for fixed trip charges', () => {
    const sources = [
      source('a', 'TRANSFER', 1, 1),
      source('b', 'TRANSFER', 2, 1, 8),
      source('c', 'PURCHASE', 2, 4),
    ];
    const result = optimize(sources, decimal(2), 100, false);
    expect(result.plans.MIXED?.cost.toString()).toBe('5');
    expect(result.plans.PURCHASE?.cost.toString()).toBe('8');
    expect(result.plans.TRANSFER?.cost.toString()).toBe('10');
    expect(result.recommended).toBe(result.plans.MIXED);
  });

  it('excludes late sources and respects quantity commitments and minimum orders', () => {
    const sources = [
      { ...source('a', 'TRANSFER', 8, 1), arrivalMs: 101 },
      { ...source('b', 'PURCHASE', 2, 4), minimum: decimal(1) },
    ];
    const result = optimize(sources, decimal(3), 100, false);
    expect(result.recommended).toBeNull();
    expect(result.plans.PARTIAL?.quantity.toString()).toBe('2');
    expect(
      optimize(sources, decimal('0.5'), 100, false).plans.PARTIAL,
    ).toBeUndefined();
  });

  it('keeps decimal precision and stable ties independent of input ordering', () => {
    const a = { ...source('a', 'TRANSFER', 1, 1), unitCost: decimal('0.1') };
    const b = { ...a, id: 'b' };
    const result = optimize([b, a], decimal('0.003'), 100, false);
    expect(result.recommended?.cost.toString()).toBe('0.0003');
    expect(result.recommended?.allocations[0].source.id).toBe('a');
  });

  it('requires matching batch identities for a single-batch request', () => {
    const result = optimize(
      [source('a', 'TRANSFER', 1, 1), source('b', 'PURCHASE', 1, 1)],
      decimal(2),
      100,
      true,
    );
    expect(result.recommended).toBeNull();
    expect(result.plans.PARTIAL?.quantity.toString()).toBe('1');
  });

  it('reports an exhausted search budget', () => {
    const result = optimize(
      [source('a', 'TRANSFER', 2, 1)],
      decimal(2),
      100,
      false,
      1,
    );
    expect(result.limited).toBe(true);
  });

  it('matches exhaustive milliquantity allocations across fixed trip boundaries', () => {
    const a = {
      ...source('a', 'TRANSFER', 1, 1),
      maximum: decimal('0.005'),
      tripCapacity: decimal('0.002'),
      unitCost: decimal('1.25'),
      tripCost: decimal('0.11'),
    };
    const b = {
      ...source('b', 'PURCHASE', 1, 1),
      maximum: decimal('0.006'),
      tripCapacity: decimal('0.003'),
      minimum: decimal('0.002'),
      unitCost: decimal('2.27'),
      tripCost: decimal('0.06'),
    };
    for (let demand = 1; demand <= 11; demand++) {
      const costs: number[] = [];
      for (let x = 0; x <= 5; x++) {
        const y = demand - x;
        if (y < 0 || y === 1 || y > 6) continue;
        costs.push(
          x * 125 +
            y * 227 +
            Math.ceil(x / 2) * 11000 +
            Math.ceil(y / 3) * 6000,
        );
      }
      const result = optimize([a, b], decimal(demand).div(1000), 100, false);
      expect(result.limited).toBe(false);
      expect(result.recommended?.cost.times(100000).toNumber()).toBe(
        costs.length ? Math.min(...costs) : undefined,
      );
    }
  });

  it('retains a feasible incumbent when the search limit is reached', () => {
    const result = optimize(
      [source('a', 'TRANSFER', 2, 1)],
      decimal(2),
      100,
      false,
      2,
    );
    expect(result.limited).toBe(true);
    expect(result.recommended?.quantity.toString()).toBe('2');
  });

  it.each([0, -1])(
    'returns no allocation for a nonpositive requirement (%s)',
    (quantity) => {
      const result = optimize(
        [source('a', 'TRANSFER', 2, 1)],
        decimal(quantity),
        100,
        false,
      );
      expect(result).toEqual({ recommended: null, plans: {}, limited: false });
    },
  );

  it('refuses to claim optimality above the candidate limit', () => {
    const candidates = Array.from({ length: 201 }, (_, index) =>
      source(String(index), 'TRANSFER', 2, 1),
    );
    expect(optimize(candidates, decimal(2), 100, false)).toEqual({
      recommended: null,
      plans: {},
      limited: true,
    });
  });
});
