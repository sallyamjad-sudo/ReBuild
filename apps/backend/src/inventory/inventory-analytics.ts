import { Prisma } from '../generated/prisma/client.js';
import {
  availability,
  commitments,
  isExpired,
  sum,
  todayUtc,
  zero,
} from './inventory-quantities.js';
import {
  locationPresentation,
  operational,
  presentLocation,
  type ScopedLocation,
} from './inventory-scope.js';

export const stockPresentation = {
  ...commitments,
  location: { select: locationPresentation },
  batch: {
    select: {
      id: true,
      materialId: true,
      batchCode: true,
      receivedAt: true,
      manufacturedAt: true,
      expiresAt: true,
      isActive: true,
      ownerCompanyId: true,
      supplier: { select: { companyId: true, status: true } },
      material: {
        select: {
          id: true,
          code: true,
          name: true,
          baseUnit: true,
          isActive: true,
          category: {
            select: { id: true, code: true, name: true, isActive: true },
          },
        },
      },
    },
  },
} satisfies Prisma.InventoryStockInclude;

export type StockRow = Prisma.InventoryStockGetPayload<{
  include: typeof stockPresentation;
}>;
export const expiringDays = 30;
export const inactivityDays = 90;
export const dayMs = 86_400_000;
export const quantityKeys = [
  'physicalQuantity',
  'usableQuantity',
  'quarantinedQuantity',
  'damagedQuantity',
  'allocatedQuantity',
  'reservedQuantity',
  'reservedWithoutAllocation',
  'freeQuantity',
  'availableQuantity',
] as const;

export function presentStock(stock: StockRow, now: Date) {
  const { supplier, ownerCompanyId, ...batch } = stock.batch;
  const quantities = availability(stock);
  if (
    (ownerCompanyId && ownerCompanyId !== stock.location.companyId) ||
    (supplier && supplier.companyId !== stock.location.companyId)
  )
    quantities.issues.push('Batch ownership conflicts with the stock location');
  const active =
    batch.isActive &&
    batch.material.isActive &&
    batch.material.category.isActive &&
    operational(stock.location);
  const expiration = !batch.expiresAt
    ? 'none'
    : isExpired(batch.expiresAt, now)
      ? 'expired'
      : batch.expiresAt.getTime() <=
          todayUtc(now).getTime() + dayMs * expiringDays
        ? 'expiring'
        : 'current';
  const eligible =
    active &&
    expiration !== 'expired' &&
    (!supplier || supplier.status === 'ACTIVE') &&
    !quantities.issues.length;
  return {
    id: stock.id,
    updatedAt: stock.updatedAt,
    batch,
    location: presentLocation(stock.location),
    ...quantities,
    active,
    expiration,
    eligible,
    availableQuantity: eligible ? quantities.freeQuantity : zero,
  };
}

export type StockItem = ReturnType<typeof presentStock>;
type QuantityGroup = Record<(typeof quantityKeys)[number], Prisma.Decimal>;

export function quantityGroups<T>(
  rows: StockItem[],
  identify: (row: StockItem) => { key: string; data: T },
) {
  const groups = new Map<
    string,
    T & { quantities: QuantityGroup; stockRecords: number }
  >();
  for (const row of rows) {
    const { key, data } = identify(row);
    const group = groups.get(key) ?? {
      ...data,
      stockRecords: 0,
      quantities: Object.fromEntries(
        quantityKeys.map((name) => [name, zero]),
      ) as QuantityGroup,
    };
    group.stockRecords++;
    for (const name of quantityKeys)
      group.quantities[name] = sum([group.quantities[name], row[name]]);
    groups.set(key, group);
  }
  return [...groups.values()];
}

export function byMaterial(rows: StockItem[]) {
  return quantityGroups(rows, ({ batch: { material } }) => ({
    key: material.id,
    data: { material },
  }));
}

export function byUnit(rows: StockItem[]) {
  return quantityGroups(rows, ({ batch: { material } }) => ({
    key: material.baseUnit,
    data: { unit: material.baseUnit },
  }));
}

type AlertType =
  | 'low-stock'
  | 'out-of-stock'
  | 'expiring'
  | 'expired'
  | 'quarantined'
  | 'damaged'
  | 'inactive'
  | 'inconsistent';
type Severity = 'critical' | 'warning' | 'info';
type Alert = {
  id: string;
  type: AlertType;
  severity: Severity;
  explanation: string;
  stockId?: string;
  locationId: string;
  materialId: string;
  material: string;
  location: string;
  quantity: Prisma.Decimal;
  unit: string;
  minimumQuantity?: Prisma.Decimal;
};

type Threshold = Prisma.InventoryStockThresholdGetPayload<{
  include: {
    material: {
      select: {
        id: true;
        name: true;
        baseUnit: true;
        isActive: true;
        category: { select: { isActive: true } };
      };
    };
  };
}>;

export const thresholdMaterial = {
  select: {
    id: true,
    name: true,
    baseUnit: true,
    isActive: true,
    category: { select: { isActive: true } },
  },
} as const;

export function inventoryAlerts(
  rows: StockItem[],
  locations: ScopedLocation[],
  thresholds: Threshold[],
  lastMovements: Map<string, Date>,
  now: Date,
) {
  const alerts: Alert[] = [];
  const lookups = new Map(locations.map((location) => [location.id, location]));
  const available = new Map<string, Prisma.Decimal>();
  const tracked = new Map<
    string,
    {
      material: { id: string; name: string; baseUnit: string };
      location: string;
      locationId: string;
    }
  >();
  const configured = new Set(
    thresholds.map(
      ({ materialId, locationId }) => `${materialId}:${locationId}`,
    ),
  );
  for (const row of rows) {
    const {
      batch: { material },
      location,
    } = row;
    const key = `${material.id}:${location.id}`;
    available.set(
      key,
      sum([available.get(key) ?? zero, row.availableQuantity]),
    );
    if (row.active)
      tracked.set(key, {
        material,
        location: location.name,
        locationId: location.id,
      });
    const append = (
      type: AlertType,
      severity: Severity,
      quantity: Prisma.Decimal,
      explanation: string,
    ) =>
      alerts.push({
        id: `${type}:${row.id}`,
        type,
        severity,
        quantity,
        explanation,
        stockId: row.id,
        locationId: location.id,
        location: location.name,
        materialId: material.id,
        material: material.name,
        unit: material.baseUnit,
      });
    if (row.issues.length)
      append(
        'inconsistent',
        'critical',
        row.freeQuantity,
        row.issues.join('. '),
      );
    if (
      row.physicalQuantity.gt(0) &&
      (row.expiration === 'expired' || row.expiration === 'expiring')
    )
      append(
        row.expiration,
        row.expiration === 'expired' ? 'critical' : 'warning',
        row.physicalQuantity,
        `Batch ${row.batch.batchCode} expiry is ${row.batch.expiresAt?.toISOString().slice(0, 10)} (UTC).`,
      );
    if (row.quarantinedQuantity.gt(0))
      append(
        'quarantined',
        'warning',
        row.quarantinedQuantity,
        'Quarantined balance requires inspection.',
      );
    if (row.damagedQuantity.gt(0))
      append(
        'damaged',
        'warning',
        row.damagedQuantity,
        'Damaged balance is unavailable for issue.',
      );
    const activity =
      lastMovements.get(`${row.batch.id}:${location.id}`) ?? row.updatedAt;
    if (
      row.active &&
      row.physicalQuantity.gt(0) &&
      now.getTime() - activity.getTime() >= inactivityDays * dayMs
    )
      append(
        'inactive',
        'info',
        row.physicalQuantity,
        `No recorded movement within ${inactivityDays} days.`,
      );
  }
  for (const [key, row] of tracked) {
    if (configured.has(key) || !available.get(key)?.eq(0)) continue;
    alerts.push({
      id: `out-of-stock:${key}`,
      type: 'out-of-stock',
      severity: 'critical',
      quantity: zero,
      explanation:
        'No eligible free stock is available at this stocked location.',
      location: row.location,
      locationId: row.locationId,
      material: row.material.name,
      materialId: row.material.id,
      unit: row.material.baseUnit,
    });
  }
  for (const threshold of thresholds) {
    const { material, locationId } = threshold;
    const location = lookups.get(locationId);
    if (
      !location ||
      !operational(location) ||
      !material.isActive ||
      !material.category.isActive
    )
      continue;
    const key = `${material.id}:${locationId}`;
    const quantity = available.get(key) ?? zero;
    if (quantity.gte(threshold.minimumQuantity)) continue;
    const type = quantity.eq(0) ? 'out-of-stock' : 'low-stock';
    alerts.push({
      id: `${type}:${key}`,
      type,
      severity: quantity.eq(0) ? 'critical' : 'warning',
      quantity,
      explanation: quantity.eq(0)
        ? 'No eligible free stock at this location.'
        : 'Eligible free stock is below the configured minimum.',
      locationId,
      location: presentLocation(location).name,
      materialId: material.id,
      material: material.name,
      unit: material.baseUnit,
      minimumQuantity: threshold.minimumQuantity,
    });
  }
  const rank = { critical: 0, warning: 1, info: 2 };
  return alerts.sort(
    (a, b) => rank[a.severity] - rank[b.severity] || a.id.localeCompare(b.id),
  );
}

export function recommend(
  rows: StockItem[],
  required: Prisma.Decimal,
  strategy: 'FIFO' | 'FEFO',
  receipts: Map<string, Date>,
) {
  const eligible = rows
    .filter((row) => row.availableQuantity.gt(0))
    .map((row) => {
      const receiptDate =
        receipts.get(`${row.batch.id}:${row.location.id}`) ??
        row.batch.receivedAt;
      return {
        row,
        receiptDate,
        rankingDate: strategy === 'FIFO' ? receiptDate : row.batch.expiresAt,
      };
    });
  eligible.sort((a, b) => {
    const rank = (date: Date | null) =>
      date?.getTime() ?? Number.MAX_SAFE_INTEGER;
    return (
      rank(a.rankingDate) - rank(b.rankingDate) ||
      rank(a.receiptDate) - rank(b.receiptDate) ||
      a.row.id.localeCompare(b.row.id)
    );
  });
  let remaining = required;
  const items = eligible.map(({ row, receiptDate, rankingDate }) => {
    const suggestedQuantity = Prisma.Decimal.min(
      remaining,
      row.availableQuantity,
    );
    remaining = remaining.minus(suggestedQuantity);
    return {
      stockId: row.id,
      batch: row.batch,
      location: row.location,
      receiptDate,
      rankingDate,
      availableQuantity: row.availableQuantity,
      suggestedQuantity,
      explanation: rankingDate
        ? strategy === 'FIFO'
          ? 'Earliest recorded receipt first'
          : 'Earliest valid expiry first'
        : strategy === 'FIFO'
          ? 'Missing receipt date, ranked after dated receipts'
          : 'Missing expiry date, ranked after dated expiries',
    };
  });
  return {
    strategy,
    requiredQuantity: required,
    remainingQuantity: remaining,
    covered: remaining.eq(0),
    items,
  };
}
