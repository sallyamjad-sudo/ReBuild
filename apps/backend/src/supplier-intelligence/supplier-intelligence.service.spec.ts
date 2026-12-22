import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthorizationService } from '../auth/authorization.service.js';
import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { SupplierIntelligenceService } from './supplier-intelligence.service.js';

const decimal = (value: string) => new Prisma.Decimal(value);
const approvedAt = new Date('2026-01-02T00:00:00Z');
const validUntil = new Date('2027-01-01T00:00:00Z');
const readyAt = new Date('2026-07-01T00:00:00Z');
const commitment = {
  id: 'commitment',
  procurementLines: [],  confirmedQuantity: decimal('5.001'),
  remainingQuantity: decimal('5.001'),
  confirmedAt: approvedAt,
  expiresAt: validUntil,
  readyAt,
};
const quote = {
  id: 'quote',
  unit: 'kg',
  currencyCode: 'USD',
  unitPrice: decimal('0.1001'),
  minimumQuantity: decimal('0'),
  handlingFee: decimal('1'),
  deliveryFee: decimal('2'),
  deliveryIncludesTransport: true,
  approvedAt,
  validUntil,
  commitments: [commitment],
  dispatchLocation: { supplierId: 'supplier' },
};
const offer = {
  id: 'offer',
  supplier: { id: 'supplier', name: 'Synthetic supplier' },
  minimumOrderQuantity: decimal('0'),
  estimatedLeadTimeDays: 2,
  quotations: [quote],
};
const input = {
  materialId: 'material',
  requiredQuantity: '5.001',
  currencyCode: 'USD',
};

describe('SupplierIntelligenceService', () => {
  const assertPermission = vi.fn();
  const prisma = {
    material: { findFirst: vi.fn() },
    supplierMaterialOffer: { findMany: vi.fn() },
    project: { findUnique: vi.fn() },
    purchaseOrder: { findMany: vi.fn() },
  };
  const service = new SupplierIntelligenceService(
    prisma as unknown as PrismaService,
    { assertPermission } as unknown as AuthorizationService,
  );

  beforeEach(() => {
    vi.resetAllMocks();
    prisma.material.findFirst.mockResolvedValue({
      id: 'material',
      baseUnit: 'kg',
    });
    prisma.project.findUnique.mockResolvedValue({ companyId: 'company' });
  });

  it('uses active material, scoped offers, approved quotes and current commitments', async () => {
    prisma.supplierMaterialOffer.findMany.mockResolvedValue([offer]);
    const result = await service.compare('user', 'company', input);
    expect(assertPermission).toHaveBeenCalledWith(
      'user',
      'supplier-intelligence.read',
      { companyId: 'company' },
    );
    expect(prisma.material.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'material', isActive: true },
      }),
    );
    expect(prisma.supplierMaterialOffer.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          materialId: 'material',
          isActive: true,
          supplier: { companyId: 'company', status: 'ACTIVE' },
        },
        select: expect.objectContaining({
          quotations: expect.objectContaining({
            where: expect.objectContaining({
              approvedAt: { lte: result.asOf },
              approvedById: { not: null },
              validFrom: { lte: result.asOf },
              validUntil: { gt: result.asOf },
              revokedAt: null,
              dispatchLocation: expect.objectContaining({
                companyId: 'company',
              }),
            }),
            select: expect.objectContaining({
              commitments: expect.objectContaining({
                where: expect.objectContaining({
                  confirmedAt: { lte: result.asOf },
                  expiresAt: { gt: result.asOf },
                  remainingQuantity: { gt: 0 },
                  revokedAt: null,
                }),
              }),
            }),
          }),
        }),
      }),
    );
    expect(result.recommendation).toMatchObject({
      quotationId: 'quote',
      total: '3.5006001',
    });
    expect(result.candidates[0].quotations[0]).toMatchObject({
      costCommitmentId: 'commitment',
    });
  });

  it('reports incomplete offers and guards against incompatible records and fees', async () => {
    prisma.supplierMaterialOffer.findMany.mockResolvedValue([
      {
        ...offer,
        quotations: [
          {
            ...quote,
            unit: 'each',
            currencyCode: 'ILS',
            handlingFee: null,
            commitments: [],
          },
          {
            ...quote,
            id: 'foreign',
            dispatchLocation: { supplierId: 'another' },
          },
        ],
      },
      {
        ...offer,
        supplier: { id: 'missing', name: 'No current quotes' },
        quotations: [],
      },
    ]);
    const result = await service.compare('user', 'company', input);
    expect(result.ranking).toEqual([]);
    expect(result.candidates[0].missing).toEqual([
      'NO_CURRENT_APPROVED_QUOTATION',
    ]);
    expect(result.candidates[1].quotations).toHaveLength(1);
    expect(result.candidates[1].quotations[0].reasons).toEqual([
      'UNIT_MISMATCH',
      'CURRENCY_MISMATCH',
      'INSUFFICIENT_SINGLE_COMMITMENT',
      'COMPLETE_DELIVERED_COST_UNVERIFIED',
    ]);
  });

  it('separates too-late stock from readiness without verified arrival', async () => {
    prisma.supplierMaterialOffer.findMany.mockResolvedValue([offer]);
    const compare = (deadline: string) =>
      service.compare('user', 'company', { ...input, deadline });
    expect(
      (await compare('2026-06-30T00:00:00Z')).candidates[0].quotations[0]
        .reasons,
    ).toEqual(['READY_AFTER_DEADLINE']);
    expect((await compare(readyAt.toISOString())).ranking).toEqual([]);
    expect(
      (await compare(readyAt.toISOString())).candidates[0].quotations[0]
        .reasons,
    ).toEqual(['DELIVERY_ARRIVAL_UNVERIFIED']);
    expect(
      (await compare('2026-07-02T00:00:00Z')).candidates[0].quotations[0]
        .reasons,
    ).toEqual(['DELIVERY_ARRIVAL_UNVERIFIED']);
  });

  it('ranks exact large costs and resolves equal costs deterministically per supplier', async () => {
    const quantity = '999999999999999.999';
    const largeQuote = {
      ...quote,
      unitPrice: decimal('99999999999999.9999'),
      commitments: [
        {
          ...commitment,
          remainingQuantity: decimal(quantity),
          procurementLines: [],          confirmedQuantity: decimal(quantity),
        },
      ],
    };
    prisma.supplierMaterialOffer.findMany.mockResolvedValue([
      {
        ...offer,
        quotations: [
          { ...largeQuote, id: 'c' },
          { ...largeQuote, id: 'a' },
        ],
      },
      {
        ...offer,
        supplier: { id: 'other', name: 'Other synthetic supplier' },
        quotations: [
          { ...largeQuote, id: 'b', dispatchLocation: { supplierId: 'other' } },
        ],
      },
    ]);
    const result = await service.compare('user', 'company', {
      ...input,
      requiredQuantity: quantity,
    });
    expect(result.ranking.map(({ quotationId }) => quotationId)).toEqual([
      'a',
      'b',
    ]);
    expect(result.ranking[0].total).toBe(
      '99999999999999999800000000003.0000001',
    );
  });

  it('agrees with an integer cost oracle and excludes cheaper ineligible quotes', async () => {
    const quotes = [
      {
        ...quote,
        id: 'cheap-short',
        unitPrice: decimal('0.01'),
        commitments: [{ ...commitment, remainingQuantity: decimal('5.000') }],
      },
      {
        ...quote,
        id: 'cheap-minimum',
        unitPrice: decimal('0.01'),
        minimumQuantity: decimal('5.002'),
      },
      { ...quote, id: 'unknown-delivery', deliveryFee: null },
      {
        ...quote,
        id: 'winner',
        unitPrice: decimal('1.2345'),
        handlingFee: decimal('0'),
        deliveryFee: decimal('0.75'),
      },
      {
        ...quote,
        id: 'higher-total',
        unitPrice: decimal('1.2344'),
        handlingFee: decimal('1'),
        deliveryFee: decimal('0.75'),
      },
    ];
    prisma.supplierMaterialOffer.findMany.mockResolvedValue([
      { ...offer, quotations: quotes },
    ]);
    const before = JSON.stringify(quotes);
    const result = await service.compare('user', 'company', input);
    const scaledTotal = 5001n * 12345n + 75n * 100000n;
    const expectedTotal =
      scaledTotal / 10000000n +
      '.' +
      (scaledTotal % 10000000n).toString().padStart(7, '0');
    expect(result.ranking).toEqual([
      { supplierId: 'supplier', quotationId: 'winner', total: expectedTotal },
    ]);
    expect(
      result.candidates[0].quotations.slice(0, 3).map(({ reasons }) => reasons),
    ).toEqual([
      ['INSUFFICIENT_SINGLE_COMMITMENT'],
      ['BELOW_MINIMUM_ORDER'],
      ['COMPLETE_DELIVERED_COST_UNVERIFIED'],
    ]);
    expect(JSON.stringify(quotes)).toBe(before);
  });
  it('reports issued orders separately from receipt evidence', async () => {
    const receipt = {
      id: 'receipt',
      purchaseOrderId: 'order',
      receivedAt: readyAt,
      receivedQuantity: decimal('4.999'),
      materialBatch: { materialId: 'material', supplierId: 'supplier' },
    };
    const order = {
      id: 'order',
      issuedAt: approvedAt,
      expectedDeliveryDate: validUntil,
      supplier: offer.supplier,
      purchaseOrderItems: [
        {
          id: 'line',
          materialId: 'material',
          unit: 'kg',
          material: { baseUnit: 'kg' },
          orderedQuantity: decimal('5.001'),
          receiptLines: [
            receipt,
            { ...receipt, id: 'foreign', purchaseOrderId: 'other' },
            {
              ...receipt,
              id: 'early',
              receivedAt: new Date('2025-01-01T00:00:00Z'),
            },
            {
              ...receipt,
              id: 'wrong-batch',
              materialBatch: { ...receipt.materialBatch, supplierId: 'other' },
            },
            {
              ...receipt,
              id: 'second',
              purchaseOrderId: null,
              receivedQuantity: decimal('0.001'),
            },
          ],
        },
        {
          id: 'line2',
          materialId: 'material',
          unit: 'box',
          material: { baseUnit: 'kg' },
          orderedQuantity: decimal('1'),
          receiptLines: [{ ...receipt, id: 'wrong-unit' }],
        },
      ],
    };
    prisma.purchaseOrder.findMany.mockResolvedValue([order]);
    const result = await service.scorecard('user', 'project', 'supplier');
    expect(assertPermission).toHaveBeenCalledWith(
      'user',
      'supplier-intelligence.read',
      { companyId: 'company', projectId: 'project' },
    );
    expect(prisma.purchaseOrder.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          companyId: 'company',
          projectId: 'project',
          supplierId: 'supplier',
        }),
      }),
    );
    expect(result.orderHistory.count).toBe(1);
    expect(result.fulfillment).toMatchObject({
      observedLines: 1,
      totalLines: 2,
      lines: [
        {
          receivedQuantity: '5',
          difference: '-0.001',
          receiptEvidence: [{ id: 'receipt' }, { id: 'second' }],
        },
        { receivedQuantity: null, difference: null, receiptEvidence: [] },
      ],
    });
    expect(result.onTimeDelivery.status).toBe('NOT_MEASURABLE');
    expect(result.quality.status).toBe('NOT_MEASURABLE');

    order.purchaseOrderItems[0].receiptLines = [];
    expect(
      (await service.scorecard('user', 'project', 'supplier')).fulfillment
        .status,
    ).toBe('INSUFFICIENT_DATA');
  });
});
