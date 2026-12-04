import { Prisma } from '../generated/prisma/client.js';

export const ExactDecimal = Prisma.Decimal.clone({ precision: 40 });
export const materialSelect = { id: true, name: true, baseUnit: true } as const;
export type AnalyticsMaterial = Prisma.MaterialGetPayload<{
  select: typeof materialSelect;
}>;
export type Evidence = {
  material: AnalyticsMaterial;
  quantity: Prisma.Decimal;
};

export function tally<T extends { material: AnalyticsMaterial }>(
  records: readonly T[],
  value: (row: T) => Prisma.Decimal,
  dimensions: (row: T) => Record<string, string> = () => ({}),
) {
  const groups = new Map<
    string,
    {
      materialId: string;
      name: string;
      unit: string;
      dimensions: Record<string, string>;
      value: Prisma.Decimal;
      evidenceCount: number;
    }
  >();
  for (const row of records) {
    const { id, name, baseUnit } = row.material;
    const labels = dimensions(row);
    const key = JSON.stringify([id, baseUnit, labels]);
    const group = groups.get(key) ?? {
      materialId: id,
      name,
      unit: baseUnit,
      dimensions: labels,
      value: new ExactDecimal(0),
      evidenceCount: 0,
    };
    group.value = group.value.plus(value(row));
    group.evidenceCount++;
    groups.set(key, group);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, group]) => ({
      ...group,
      value: group.value.toFixed(),
    }));
}

export function measured<T>(
  definition: string,
  values: readonly T[],
  excludedRecords = 0,
) {
  return {
    definition,
    status: values.length ? 'HAS_EVIDENCE' : 'INSUFFICIENT_DATA',
    excludedRecords,
    values,
  };
}

export function unavailable(reason: string) {
  return { status: 'NOT_MEASURABLE', reason };
}
