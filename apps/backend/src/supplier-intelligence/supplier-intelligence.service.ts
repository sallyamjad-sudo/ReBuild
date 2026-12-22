import { commitmentOrders, uncommitted } from '../project-fulfillment/commitment-balance.js';
import { Injectable, NotFoundException } from '@nestjs/common';
import { AuthorizationService } from '../auth/authorization.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { CompareSuppliersDto } from './supplier-intelligence.dto.js';

const readPermission = 'supplier-intelligence.read';
const CostDecimal = Prisma.Decimal.clone({ precision: 40 });

@Injectable()
export class SupplierIntelligenceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorization: AuthorizationService,
  ) {}

  async compare(userId: string, companyId: string, input: CompareSuppliersDto) {
    await this.authorization.assertPermission(userId, readPermission, {
      companyId,
    });
    const now = new Date();
    const quantity = new Prisma.Decimal(input.requiredQuantity);
    const deadline = input.deadline ? new Date(input.deadline) : null;
    const material = await this.prisma.material.findFirst({
      where: { id: input.materialId, isActive: true },
      select: { id: true, baseUnit: true },
    });
    if (!material) throw new NotFoundException('Active material not found');

    const offers = await this.prisma.supplierMaterialOffer.findMany({
      where: {
        materialId: material.id,
        isActive: true,
        supplier: { companyId, status: 'ACTIVE' },
      },
      select: {
        id: true,
        minimumOrderQuantity: true,
        estimatedLeadTimeDays: true,
        supplier: { select: { id: true, name: true } },
        quotations: {
          where: {
            approvedAt: { lte: now },
            approvedById: { not: null },
            validFrom: { lte: now },
            validUntil: { gt: now },
            revokedAt: null,
            dispatchLocation: {
              companyId,
              supplierId: { not: null },
              siteId: null,
              inventoryLocationId: null,
              warehouseId: null,
            },
          },
          orderBy: { id: 'asc' },
          select: {
            id: true,
            unit: true,
            currencyCode: true,
            unitPrice: true,
            minimumQuantity: true,
            handlingFee: true,
            deliveryFee: true,
            deliveryIncludesTransport: true,
            approvedAt: true,
            validUntil: true,
            dispatchLocation: { select: { supplierId: true } },
            commitments: {
              where: {
                confirmedAt: { lte: now },
                expiresAt: { gt: now },
                remainingQuantity: { gt: 0 },
                revokedAt: null,
              },
              orderBy: { id: 'asc' },
              select: {
                id: true,
                confirmedAt: true,
                expiresAt: true,
                readyAt: true,
                confirmedQuantity: true,
                remainingQuantity: true, procurementLines: commitmentOrders,
              },
            },
          },
        },
      },
      orderBy: { id: 'asc' },
    });

    const suppliers = new Map<
      string,
      {
        id: string;
        name: string;
        quotations: Array<{
          id: string;
          unit: string;
          currencyCode: string;
          unitPrice: string;
          estimatedLeadTimeDays: number | null;
          costCommitmentId: string | null;
          approvedAt: Date | null;
          validUntil: Date;
          commitments: Array<{
            id: string;
            confirmedAt: Date;
            expiresAt: Date;
            readyAt: Date;
            remainingQuantity: string;
          }>;
          reasons: string[];
          costs: {
            material: string;
            handling: string;
            delivery: string;
            total: string;
          } | null;
        }>;
      }
    >();
    for (const offer of offers) {
      const supplier = suppliers.get(offer.supplier.id) ?? {
        id: offer.supplier.id,
        name: offer.supplier.name,
        quotations: [],
      };
      suppliers.set(supplier.id, supplier);
      for (const quote of offer.quotations) {
        if (quote.dispatchLocation.supplierId !== supplier.id) continue;
        const commitments = quote.commitments.filter((item) =>
          item.remainingQuantity.lte(item.confirmedQuantity),
        ).map(row => ({...row, remainingQuantity: uncommitted(row)}));
        const reasons: string[] = [];
        if (quote.unit !== material.baseUnit) reasons.push('UNIT_MISMATCH');
        if (quote.currencyCode !== input.currencyCode)
          reasons.push('CURRENCY_MISMATCH');
        if (
          quantity.lt(
            Prisma.Decimal.max(
              offer.minimumOrderQuantity,
              quote.minimumQuantity,
            ),
          )
        ) {
          reasons.push('BELOW_MINIMUM_ORDER');
        }
        const sufficient = commitments.filter((item) =>
          item.remainingQuantity.gte(quantity),
        );
        if (!sufficient.length) reasons.push('INSUFFICIENT_SINGLE_COMMITMENT');
        if (deadline) {
          reasons.push(
            sufficient.length &&
              sufficient.every((item) => item.readyAt > deadline)
              ? 'READY_AFTER_DEADLINE'
              : 'DELIVERY_ARRIVAL_UNVERIFIED',
          );
        }
        if (
          quote.unitPrice.lt(0) ||
          !quote.deliveryIncludesTransport ||
          quote.handlingFee === null ||
          quote.handlingFee.lt(0) ||
          quote.deliveryFee === null ||
          quote.deliveryFee.lt(0)
        ) {
          reasons.push('COMPLETE_DELIVERED_COST_UNVERIFIED');
        }

        const materialCost = new CostDecimal(quote.unitPrice).times(quantity);
        const costs =
          !reasons.length &&
          quote.handlingFee !== null &&
          quote.deliveryFee !== null
            ? {
                material: materialCost.toFixed(),
                handling: quote.handlingFee.toFixed(),
                delivery: quote.deliveryFee.toFixed(),
                total: materialCost
                  .plus(quote.handlingFee)
                  .plus(quote.deliveryFee)
                  .toFixed(),
              }
            : null;
        supplier.quotations.push({
          id: quote.id,
          unit: quote.unit,
          currencyCode: quote.currencyCode,
          unitPrice: quote.unitPrice.toFixed(),
          approvedAt: quote.approvedAt,
          estimatedLeadTimeDays: offer.estimatedLeadTimeDays,
          costCommitmentId: costs ? sufficient[0].id : null,
          validUntil: quote.validUntil,
          commitments: commitments.map(
            ({ id, confirmedAt, expiresAt, readyAt, remainingQuantity }) => ({
              id,
              confirmedAt,
              expiresAt,
              readyAt,
              remainingQuantity: remainingQuantity.toFixed(),
            }),
          ),
          reasons,
          costs,
        });
      }
    }

    const compareCosts = (
      a: { total: string; quotationId: string },
      b: { total: string; quotationId: string },
    ) =>
      new Prisma.Decimal(a.total).comparedTo(b.total) ||
      a.quotationId.localeCompare(b.quotationId);
    const candidates = [...suppliers.values()].sort((a, b) =>
      a.id.localeCompare(b.id),
    );
    const ranking = candidates
      .flatMap((supplier) =>
        supplier.quotations
          .flatMap((quote) =>
            quote.costs
              ? [
                  {
                    supplierId: supplier.id,
                    quotationId: quote.id,
                    total: quote.costs.total,
                  },
                ]
              : [],
          )
          .sort(compareCosts)
          .slice(0, 1),
      )
      .sort(compareCosts);
    return {
      asOf: now,
      material,
      requiredQuantity: quantity.toFixed(),
      currencyCode: input.currencyCode,
      deadline,
      candidates: candidates.map((supplier) => ({
        ...supplier,
        evidenceCount: supplier.quotations.length,
        coverage: supplier.quotations.some((quote) => quote.costs)
          ? 'COMPARABLE'
          : 'INSUFFICIENT_DATA',
        missing: supplier.quotations.length
          ? []
          : ['NO_CURRENT_APPROVED_QUOTATION'],
      })),
      rankingBasis: 'SINGLE_COMMITMENT_QUOTED_COST',
      ranking,
      recommendation: ranking.length
        ? { ...ranking[0], reason: 'LOWEST_COMPARABLE_QUOTED_COST' }
        : null,
    };
  }

  async scorecard(userId: string, projectId: string, supplierId: string) {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { companyId: true },
    });
    if (!project) throw new NotFoundException('Project not found');
    await this.authorization.assertPermission(userId, readPermission, {
      ...project,
      projectId,
    });

    const now = new Date();
    const orders = await this.prisma.purchaseOrder.findMany({
      where: {
        projectId,
        companyId: project.companyId,
        supplierId,
        supplier: { companyId: project.companyId },
        issuedAt: { lte: now },
        status: { in: ['ISSUED', 'PARTIALLY_RECEIVED', 'RECEIVED'] },
      },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        issuedAt: true,
        expectedDeliveryDate: true,
        supplier: { select: { id: true, name: true } },
        purchaseOrderItems: {
          orderBy: { id: 'asc' },
          select: {
            id: true,
            materialId: true,
            orderedQuantity: true,
            unit: true,
            material: { select: { baseUnit: true } },
            receiptLines: {
              where: {
                receivedAt: { lte: now },
                receivedQuantity: { gt: 0 },
              },
              orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
              select: {
                id: true,
                receivedAt: true,
                receivedQuantity: true, usableQuantity:true, damagedQuantity:true, quarantinedQuantity:true,
                purchaseOrderId: true,
                materialBatch: {
                  select: { materialId: true, supplierId: true },
                },
              },
            },
          },
        },
      },
    });
    if (!orders.length)
      throw new NotFoundException(
        'No issued orders for supplier in this project',
      );

    const coverage = orders.flatMap((order) =>
      order.purchaseOrderItems.map((item) => {
        const receipts = item.receiptLines.filter(
          (receipt) =>
            item.unit === item.material.baseUnit &&
            (receipt.purchaseOrderId === null ||
              receipt.purchaseOrderId === order.id) &&
            receipt.materialBatch.materialId === item.materialId &&
            receipt.materialBatch.supplierId === supplierId &&
            order.issuedAt !== null &&
            receipt.receivedAt >= order.issuedAt,
        );
        const received = receipts.reduce(
          (sum, receipt) => sum.plus(receipt.receivedQuantity),
          new Prisma.Decimal(0),
        );
        return {
          orderId: order.id,
          orderLineId: item.id,
          materialId: item.materialId,
          unit: item.unit,
          orderedQuantity: item.orderedQuantity.toFixed(),
          receivedQuantity: receipts.length ? received.toFixed() : null,
          difference: receipts.length
            ? received.minus(item.orderedQuantity).toFixed()
            : null,
          receiptEvidence: receipts.map(({ id, receivedAt, usableQuantity, damagedQuantity, quarantinedQuantity }) => ({
            usable: usableQuantity?.toFixed() ?? null,
            damaged: damagedQuantity?.toFixed() ?? null,
            quarantined: quarantinedQuantity?.toFixed() ?? null,
            id,
            receivedAt,
          })),
        };
      }),
    );
    return {
      asOf: now,
      supplier: { id: orders[0].supplier.id, name: orders[0].supplier.name },
      orderHistory: {
        count: orders.length,
        orders: orders.map(({ id, issuedAt, expectedDeliveryDate }) => ({
          id,
          issuedAt,
          expectedDeliveryDate,
        })),
      },
      fulfillment: {
        status: coverage.some((line) => line.receiptEvidence.length)
          ? 'OBSERVED'
          : 'INSUFFICIENT_DATA',
        observedLines: coverage.filter((line) => line.receiptEvidence.length)
          .length,
        totalLines: coverage.length,
        lines: coverage,
      },
      onTimeDelivery: {
        status: 'NOT_MEASURABLE',
        reason: 'ORDER_DEADLINE_TIME_ZONE_UNVERIFIED',
      },
      quality: {
        status: 'NOT_MEASURABLE',
        reason: 'NO_VERIFIED_PROCUREMENT_QUALITY_EVIDENCE',
      },
    };
  }
}
