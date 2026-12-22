import { freeBalance } from '../inventory/inventory-quantities.js';
import type { Prisma } from '../generated/prisma/client.js';
import { ExactDecimal, materialSelect } from './analytics-metrics.js';

export type ProjectEvidenceScope = { companyId: string; projectId: string };

export function projectInventoryLocation(
  scope: ProjectEvidenceScope,
): Prisma.InventoryLocationWhereInput {
  return {
    companyId: scope.companyId,
    OR: [
      { warehouseId: null, site: { projectId: scope.projectId } },
      { siteId: null, warehouse: { ...scope, warehouseType: 'PROJECT' } },
    ],
  };
}

export const projectStockSelect = {
  batch: { select: { material: { select: materialSelect } } },
  usableQuantity: true,
  projectAllocations: { select: { projectId: true, quantity: true } },
  reservations: {
    where: { status: 'ACTIVE', projectAllocationId: null },
    select: { quantity: true },
  },
} satisfies Prisma.InventoryStockSelect;

type StockEvidence = Prisma.InventoryStockGetPayload<{
  select: typeof projectStockSelect;
}>;

export function projectStockEvidence(
  stock: readonly StockEvidence[],
  projectId: string,
) {
  return stock.flatMap((row) => {
    if (
      !row.usableQuantity.gte(0) ||
      row.projectAllocations.some(({ quantity }) => !quantity.gte(0)) ||
      row.reservations.some(({ quantity }) => !quantity.gte(0))
    )
      return [];
    const total = (records: readonly { quantity: Prisma.Decimal }[]) =>
      records.reduce(
        (sum, record) => sum.plus(record.quantity),
        new ExactDecimal(0),
      );
    return [
      {
        material: row.batch.material,
        allocated: total(
          row.projectAllocations.filter(
            (allocation) => allocation.projectId === projectId,
          ),
        ),
        available: ExactDecimal.max(
          0,
          freeBalance(row.usableQuantity, total(row.projectAllocations), total(row.reservations)),
        ),
      },
    ];
  });
}
