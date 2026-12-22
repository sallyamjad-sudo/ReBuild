import { Prisma } from '../generated/prisma/client.js';
import { ConflictException } from '@nestjs/common';
import { sum } from '../inventory/inventory-quantities.js';

// Same definition as ProcurementService.checkOrderBalance: drafts also hold capacity.
export const commitmentOrders = {
  where: { purchaseOrder: { status: { not: 'CANCELLED' } } },
  select: { orderedQuantity: true },
} satisfies Prisma.PurchaseOrderItemFindManyArgs;

export function uncommitted(row: {
  remainingQuantity: Prisma.Decimal;
  procurementLines: { orderedQuantity: Prisma.Decimal }[];
}) {
  return Prisma.Decimal.max(
    0,
    row.remainingQuantity.minus(
      sum(row.procurementLines.map((line) => line.orderedQuantity)),
    ),
  );
}

export const linkedDemand = {
  where: { status: { not: 'CANCELLED' } },
  select: {
    companyId: true,
    projectId: true,
    materialId: true,
    fulfilledQuantity: true,
    purchaseRequestItems: {
      where: {
        purchaseRequest: { status: { notIn: ['CANCELLED', 'REJECTED'] } },
      },
      select: {
        requestedQuantity: true,
        purchaseOrderItems: {
          where: commitmentOrders.where,
          select: { receivedQuantity: true },
        },
      },
    },
  },
} satisfies Prisma.MaterialDemandFindManyArgs;

// A physical receipt releases the pending commitment; only accepted stock fulfills demand.
export function purchasedCoverage(item: {
  request: { companyId: string; projectId: string };
  materialId: string;
  materialDemands: Prisma.MaterialDemandGetPayload<typeof linkedDemand>[];
}) {
  return sum(
    item.materialDemands.map((d) => {
      if (
        d.companyId !== item.request.companyId ||
        d.projectId !== item.request.projectId ||
        d.materialId !== item.materialId
      )
        throw new ConflictException('Inconsistent linked demand');
      return d.fulfilledQuantity.plus(
        sum(
          d.purchaseRequestItems.map((line) =>
            Prisma.Decimal.max(
              0,
              line.requestedQuantity.minus(
                sum(line.purchaseOrderItems.map((o) => o.receivedQuantity)),
              ),
            ),
          ),
        ),
      );
    }),
  );
}
