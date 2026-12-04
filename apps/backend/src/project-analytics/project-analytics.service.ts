import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuthorizationService } from '../auth/authorization.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { calculateRemainingDemand } from '../surplus-shortage-demand/demand-calculator.js';
import {
  ExactDecimal,
  materialSelect,
  measured,
  tally,
  unavailable,
} from './analytics-metrics.js';
import type { AnalyticsQuery } from './project-analytics.controller.js';

type Period = { gte: Date; lt: Date };

@Injectable()
export class ProjectAnalyticsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorization: AuthorizationService,
  ) {}

  overview(userId: string, projectId: string, query: AnalyticsQuery) {
    return this.report(
      userId,
      projectId,
      query,
      async (tx, scope, location, period, materialId) => {
        const quantities = await this.materialMetrics(
          tx,
          scope,
          location,
          period,
          materialId,
        );
        const optimization = await tx.optimizationOption.groupBy({
          by: ['optionType', 'remainingQuantity'],
          where: {
            isRecommended: true,
            rank: 1,
            optimizationRun: {
              companyId: scope.companyId,
              status: 'COMPLETED',
              completedAt: period,
              requestItem: {
                materialId,
                request: { ...scope, site: { projectId } },
              },
            },
          },
          _count: { _all: true },
        });
        const recommendations = (
          ['TRANSFER', 'PURCHASE', 'MIXED'] as const
        ).map((optionType) => {
          const matching = optimization.filter(
            (row) => row.optionType === optionType,
          );
          return {
            optionType,
            complete: matching
              .filter((row) => row.remainingQuantity.isZero())
              .reduce((n, row) => n + row._count._all, 0),
            partial: matching
              .filter((row) => row.remainingQuantity.gt(0))
              .reduce((n, row) => n + row._count._all, 0),
          };
        });
        return {
          ...quantities,
          recommendations: {
            definition:
              'Advisory rank-one recommendations from completed runs during the period. Reruns are counted separately.',
            values: recommendations,
          },
          estimatedSavings: unavailable('NO_VERIFIED_COMPARABLE_BASELINE'),
          documentedSavings: unavailable(
            'NO_REALIZED_COST_AND_COUNTERFACTUAL_LINK',
          ),
        };
      },
    );
  }

  materials(userId: string, projectId: string, query: AnalyticsQuery) {
    return this.report(
      userId,
      projectId,
      query,
      (tx, scope, location, period, materialId) =>
        this.materialMetrics(tx, scope, location, period, materialId),
    );
  }

  sustainability(userId: string, projectId: string, query: AnalyticsQuery) {
    return this.report(
      userId,
      projectId,
      query,
      (tx, _scope, location, period, materialId) =>
        this.sustainabilityMetrics(tx, location, period, materialId),
    );
  }

  private async report<T extends object>(
    userId: string,
    projectId: string,
    query: AnalyticsQuery,
    read: (
      tx: Prisma.TransactionClient,
      scope: { companyId: string; projectId: string },
      location: Prisma.InventoryLocationWhereInput,
      period: Period,
      materialId?: string,
    ) => Promise<T>,
  ) {
    const asOf = new Date();
    const end = query.to ? new Date(query.to) : asOf;
    const start = query.from
      ? new Date(query.from)
      : new Date(+end - 30 * 86_400_000);
    if (!Number.isFinite(+start) || !Number.isFinite(+end) || start >= end)
      throw new BadRequestException(
        'Analytics period must have a valid start before its end',
      );
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { companyId: true },
    });
    if (!project) throw new NotFoundException('Project not found');
    const scope = { companyId: project.companyId, projectId };
    await this.authorization.assertPermission(userId, 'analytics.read', scope);
    const period = { gte: start, lt: end };
    const materialId = query.materialId;
    const location: Prisma.InventoryLocationWhereInput = {
      companyId: scope.companyId,
      OR: [
        { warehouseId: null, site: { projectId } },
        { siteId: null, warehouse: { ...scope, warehouseType: 'PROJECT' } },
      ],
    };
    const header = {
      projectId,
      materialId: materialId ?? null,
      period: { start, end, endExclusive: true },
      asOf,
    };
    return this.prisma.$transaction(
      async (tx) => ({
        ...header,
        ...(await read(tx, scope, location, period, materialId)),
      }),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  private async materialMetrics(
    tx: Prisma.TransactionClient,
    scope: { companyId: string; projectId: string },
    location: Prisma.InventoryLocationWhereInput,
    period: Period,
    materialId?: string,
  ) {
    const requests = await tx.materialRequestItem.findMany({
      where: {
        materialId,
        request: {
          ...scope,
          site: { projectId: scope.projectId },
          createdAt: period,
          status: { in: ['SUBMITTED', 'PARTIALLY_FULFILLED', 'FULFILLED'] },
        },
      },
      select: {
        material: { select: materialSelect },
        requestedQuantity: true,
        unit: true,
      },
    });
    const demands = await tx.materialDemand.findMany({
      where: {
        ...scope,
        materialId,
        createdAt: period,
        status: { not: 'CANCELLED' },
        OR: [{ siteId: null }, { site: { projectId: scope.projectId } }],
      },
      select: {
        material: { select: materialSelect },
        status: true,
        source: true,
        requiredQuantity: true,
        fulfilledQuantity: true,
        requestItemId: true,
        requestItem: {
          select: {
            materialId: true,
            unit: true,
            request: {
              select: { companyId: true, projectId: true },
            },
          },
        },
        boqItem: {
          select: {
            materialId: true,
            unit: true,
            boq: { select: { projectId: true, status: true } },
          },
        },
      },
    });
    const stock = await tx.inventoryStock.findMany({
      where: {
        location: { ...location, isActive: true },
        batch: { materialId },
      },
      select: {
        batch: { select: { material: { select: materialSelect } } },
        usableQuantity: true,
        projectAllocations: { select: { projectId: true, quantity: true } },
        reservations: {
          where: { status: 'ACTIVE', projectAllocationId: null },
          select: { quantity: true },
        },
      },
    });
    const assessments = await tx.surplusAssessment.findMany({
      where: {
        companyId: scope.companyId,
        materialId,
        location,
        assessmentDate: period,
      },
      orderBy: [{ assessmentDate: 'desc' }, { id: 'asc' }],
      select: {
        id: true,
        material: { select: materialSelect },
        locationId: true,
        assessmentDate: true,
        planningHorizonDays: true,
        surplusQuantity: true,
        shortageQuantity: true,
      },
    });
    const orders = await tx.purchaseOrderItem.findMany({
      where: {
        materialId,
        purchaseOrder: {
          ...scope,
          issuedAt: period,
          supplier: { companyId: scope.companyId },
          status: { in: ['ISSUED', 'PARTIALLY_RECEIVED', 'RECEIVED'] },
        },
      },
      select: {
        material: { select: materialSelect },
        unit: true,
        orderedQuantity: true,
        unitPrice: true,
        purchaseOrder: { select: { currencyCode: true } },
      },
    });
    const receipts = await tx.purchaseReceiptLine.findMany({
      where: {
        receivedAt: period,
        purchaseOrderItem: {
          materialId,
          purchaseOrder: {
            ...scope,
            supplier: { companyId: scope.companyId },
            issuedAt: { not: null },
            status: { in: ['ISSUED', 'PARTIALLY_RECEIVED', 'RECEIVED'] },
          },
        },
      },
      select: {
        receivedAt: true,
        receivedQuantity: true,
        purchaseOrderId: true,
        materialBatch: { select: { materialId: true, supplierId: true } },
        purchaseOrderItem: {
          select: {
            unit: true,
            material: { select: materialSelect },
            purchaseOrder: {
              select: { id: true, issuedAt: true, supplierId: true },
            },
          },
        },
      },
    });
    const transfers = await tx.stockMovement.findMany({
      where: {
        createdAt: period,
        movementType: 'TRANSFER',
        batch: { materialId },
        sourceLocation: { companyId: scope.companyId },
        destinationLocation: location,
      },
      select: {
        quantity: true,
        sourceLocationId: true,
        destinationLocationId: true,
        batch: { select: { material: { select: materialSelect } } },
      },
    });

    const requested = requests.filter(
      (row) =>
        row.unit === row.material.baseUnit && row.requestedQuantity.gt(0),
    );
    const requestDemandCounts = new Map<string, number>();
    for (const row of demands) {
      if (row.source === 'MATERIAL_REQUEST' && row.requestItemId) {
        requestDemandCounts.set(
          row.requestItemId,
          (requestDemandCounts.get(row.requestItemId) ?? 0) + 1,
        );
      }
    }
    const demand = demands.filter((row) => {
      if (
        row.source === 'MATERIAL_REQUEST' &&
        (!row.requestItemId || requestDemandCounts.get(row.requestItemId) !== 1)
      )
        return false;
      if (
        row.requiredQuantity.lte(0) ||
        row.fulfilledQuantity.lt(0) ||
        row.fulfilledQuantity.gt(row.requiredQuantity) ||
        (row.status === 'FULFILLED' &&
          !row.fulfilledQuantity.eq(row.requiredQuantity))
      )
        return false;
      if (row.source === 'BOQ' && !row.boqItem) return false;
      if (
        row.boqItem &&
        (row.boqItem.materialId !== row.material.id ||
          row.boqItem.unit !== row.material.baseUnit ||
          row.boqItem.boq.status !== 'APPROVED' ||
          row.boqItem.boq.projectId !== scope.projectId)
      )
        return false;
      return (
        !row.requestItem ||
        (row.requestItem.materialId === row.material.id &&
          row.requestItem.unit === row.material.baseUnit &&
          row.requestItem.request.companyId === scope.companyId &&
          row.requestItem.request.projectId === scope.projectId)
      );
    });
    const validStock = stock.filter(
      (row) =>
        row.usableQuantity.gte(0) &&
        row.projectAllocations.every(({ quantity }) => quantity.gte(0)) &&
        row.reservations.every(({ quantity }) => quantity.gte(0)),
    );
    const stockRows = validStock.map((row) => {
      const total = (records: readonly { quantity: Prisma.Decimal }[]) =>
        records.reduce(
          (sum, record) => sum.plus(record.quantity),
          new ExactDecimal(0),
        );
      return {
        material: row.batch.material,
        allocated: total(
          row.projectAllocations.filter(
            (allocation) => allocation.projectId === scope.projectId,
          ),
        ),
        available: ExactDecimal.max(
          0,
          new ExactDecimal(row.usableQuantity)
            .minus(total(row.projectAllocations))
            .minus(total(row.reservations)),
        ),
      };
    });
    const issued = orders.filter(
      (row) => row.unit === row.material.baseUnit && row.orderedQuantity.gt(0),
    );
    const priced = issued.filter(
      (row) =>
        row.unitPrice.gte(0) &&
        /^[A-Z]{3}$/.test(row.purchaseOrder.currencyCode),
    );
    const received = receipts.flatMap((row) => {
      const { unit, material, purchaseOrder: order } = row.purchaseOrderItem;
      return unit === material.baseUnit &&
        row.receivedQuantity.gt(0) &&
        row.materialBatch.materialId === material.id &&
        row.materialBatch.supplierId === order.supplierId &&
        (!row.purchaseOrderId || row.purchaseOrderId === order.id) &&
        order.issuedAt &&
        row.receivedAt >= order.issuedAt
        ? [{ material, quantity: row.receivedQuantity }]
        : [];
    });
    const completedTransfers = transfers
      .filter(
        (row) =>
          row.quantity.gt(0) &&
          row.sourceLocationId !== row.destinationLocationId,
      )
      .map((row) => ({
        material: row.batch.material,
        quantity: row.quantity,
      }));
    const latest = new Map<string, (typeof assessments)[number]>();
    for (const assessment of assessments) {
      const key = JSON.stringify([
        assessment.material.id,
        assessment.locationId,
        assessment.planningHorizonDays,
      ]);
      if (!latest.has(key)) latest.set(key, assessment);
    }
    return {
      requested: measured(
        'Non-draft, non-cancelled request quantities by request creation date.',
        tally(requested, (row) => row.requestedQuantity),
        requests.length - requested.length,
      ),
      demand: {
        definition:
          'Current recorded demand state for non-cancelled demand records created in the period. Demand and requests are separate views.',
        required: measured(
          'Required quantity by demand source.',
          tally(
            demand,
            (row) => row.requiredQuantity,
            (row) => ({ source: row.source }),
          ),
          demands.length - demand.length,
        ),
        fulfilled: measured(
          'Recorded fulfilled demand, not a sum of procurement or stock movement.',
          tally(
            demand,
            (row) => row.fulfilledQuantity,
            (row) => ({ source: row.source }),
          ),
        ),
        remaining: measured(
          'Remaining demand using Feature 4 rules.',
          tally(demand, calculateRemainingDemand, (row) => ({
            source: row.source,
          })),
        ),
      },
      currentInventory: {
        definition:
          'Current project-site and project-warehouse stock. Independent of period.',
        available: measured(
          'Usable stock less allocations and active reservations not already linked to an allocation, floored at zero per stock row.',
          tally(stockRows, (row) => row.available),
          stock.length - validStock.length,
        ),
        allocated: measured(
          'Allocations to the reporting project at its own stock locations.',
          tally(stockRows, (row) => row.allocated),
          stock.length - validStock.length,
        ),
      },
      assessments: measured(
        'Latest assessment in the period per location, material and planning horizon. Values are snapshots and are not combined.',
        [...latest.values()].map(
          ({
            id,
            material,
            assessmentDate,
            planningHorizonDays,
            surplusQuantity,
            shortageQuantity,
          }) => ({
            id,
            material,
            assessmentDate,
            planningHorizonDays,
            surplusQuantity: surplusQuantity.toFixed(),
            shortageQuantity: shortageQuantity.toFixed(),
          }),
        ),
      ),
      procurement: {
        ordered: measured(
          'Issued order lines by issuance date.',
          tally(issued, (row) => row.orderedQuantity),
          orders.length - issued.length,
        ),
        orderedValue: measured(
          'Quoted line unit price multiplied by ordered quantity; excludes fees and is not actual payment.',
          tally(
            priced,
            (row) => new ExactDecimal(row.unitPrice).times(row.orderedQuantity),
            (row) => ({ currencyCode: row.purchaseOrder.currencyCode }),
          ).map(({ unit, ...group }) => ({
            ...group,
            unit: group.dimensions.currencyCode,
            materialUnit: unit,
          })),
          orders.length - priced.length,
        ),
        received: measured(
          'Positive linked purchase receipts by receipt date; independent of issuance period.',
          tally(received, (row) => row.quantity),
          receipts.length - received.length,
        ),
      },
      recordedInboundTransfers: measured(
        'Same-company inbound stock transfer movements by movement date. Can include internal project relocations.',
        tally(completedTransfers, (row) => row.quantity),
        transfers.length - completedTransfers.length,
      ),
    };
  }

  private async sustainabilityMetrics(
    tx: Prisma.TransactionClient,
    location: Prisma.InventoryLocationWhereInput,
    period: Period,
    materialId?: string,
  ) {
    const inventoryStock = { location, batch: { materialId } };
    const recoveries = await tx.materialRecovery.findMany({
      where: {
        inventoryStock,
        completedAt: period,
        status: 'COMPLETED',
        quantity: { gt: 0 },
      },
      select: {
        quantity: true,
        recoveryType: true,
        inventoryStockId: true,
        damageAssessment: {
          select: {
            damageReport: {
              select: { inventoryStockId: true, companyId: true },
            },
          },
        },
        inventoryStock: {
          select: {
            batch: { select: { material: { select: materialSelect } } },
          },
        },
      },
    });
    const waste = await tx.wasteRecord.findMany({
      where: {
        inventoryStock,
        completedAt: period,
        status: 'COMPLETED',
        quantity: { gt: 0 },
      },
      select: {
        quantity: true,
        wasteType: true,
        inventoryStockId: true,
        damageAssessment: {
          select: {
            damageReport: {
              select: { inventoryStockId: true, companyId: true },
            },
          },
        },
        inventoryStock: {
          select: {
            batch: { select: { material: { select: materialSelect } } },
          },
        },
      },
    });
    const verified = <
      T extends (typeof recoveries)[number] | (typeof waste)[number],
    >(
      rows: T[],
    ) =>
      rows
        .filter(
          ({ damageAssessment, inventoryStockId }) =>
            !damageAssessment ||
            (damageAssessment.damageReport.inventoryStockId ===
              inventoryStockId &&
              damageAssessment.damageReport.companyId === location.companyId),
        )
        .map((row) => ({
          ...row,
          material: row.inventoryStock.batch.material,
        }));
    const recovered = verified(recoveries);
    const handled = verified(waste);
    return {
      recovery: measured(
        'Completed material recovery by recovery type and completion date. Alternative use is reported as recorded, without assuming avoided purchases.',
        tally(
          recovered,
          (row) => row.quantity,
          (row) => ({ recoveryType: row.recoveryType }),
        ),
        recoveries.length - recovered.length,
      ),
      waste: measured(
        'Completed recycling and disposal records by type and completion date.',
        tally(
          handled,
          (row) => row.quantity,
          (row) => ({ wasteType: row.wasteType }),
        ),
        waste.length - handled.length,
      ),
      avoidedProcurement: unavailable(
        'NO_VERIFIED_REUSE_TO_DISPLACED_PURCHASE_LINK',
      ),
      surplusDiversion: unavailable('NO_VERIFIED_SURPLUS_TO_RECOVERY_LINK'),
      transportEmissions: unavailable(
        'NO_VERIFIED_EXECUTED_DISTANCE_AND_VERSIONED_EMISSION_FACTORS',
      ),
      carbonSavings: unavailable(
        'NO_VERIFIED_EMISSION_FACTORS_OR_COUNTERFACTUAL_BASELINE',
      ),
    };
  }
}
