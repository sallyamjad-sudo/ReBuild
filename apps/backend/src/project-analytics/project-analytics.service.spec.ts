import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthorizationService } from '../auth/authorization.service.js';
import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { ProjectAnalyticsService } from './project-analytics.service.js';

const d = (value: string) => new Prisma.Decimal(value);
const steel = { id: 'steel', name: 'Steel', baseUnit: 'kg' };
const pipes = { id: 'pipes', name: 'Pipes', baseUnit: 'piece' };
const period = { from: '2026-11-01', to: '2026-11-30' };
const activeDemand = {
  material: steel,
  requiredQuantity: d('12.001'),
  fulfilledQuantity: d('2.001'),
  status: 'PARTIALLY_FULFILLED',
  source: 'MANUAL',
  requestItem: null,
  boqItem: null,
};

describe('Feature 9 project analytics', () => {
  const tx = {
    materialRequestItem: { findMany: vi.fn() },
    materialDemand: { findMany: vi.fn() },
    inventoryStock: { findMany: vi.fn() },
    surplusAssessment: { findMany: vi.fn() },
    purchaseOrderItem: { findMany: vi.fn() },
    purchaseReceiptLine: { findMany: vi.fn() },
    stockMovement: { findMany: vi.fn() },
    materialRecovery: { findMany: vi.fn() },
    wasteRecord: { findMany: vi.fn() },
    optimizationOption: { groupBy: vi.fn() },
  };
  const authorize = vi.fn();
  const prisma = {
    project: { findUnique: vi.fn() },
    $transaction: vi.fn((work: (db: typeof tx) => unknown) => work(tx)),
  };
  const service = new ProjectAnalyticsService(
    prisma as unknown as PrismaService,
    { assertPermission: authorize } as unknown as AuthorizationService,
  );

  beforeEach(() => {
    vi.clearAllMocks();
    authorize.mockReset();
    prisma.project.findUnique.mockResolvedValue({ companyId: 'company' });
    for (const delegate of Object.values(tx)) {
      for (const query of Object.values(delegate)) query.mockResolvedValue([]);
    }
  });

  it('groups request, demand and available stock separately by material and unit', async () => {
    tx.materialRequestItem.findMany.mockResolvedValue([
      { material: steel, unit: 'kg', requestedQuantity: d('5.001') },
      { material: steel, unit: 'kg', requestedQuantity: d('0.002') },
      { material: steel, unit: 'box', requestedQuantity: d('100') },
      { material: pipes, unit: 'piece', requestedQuantity: d('1') },
    ]);
    const requestDemand = {
      ...activeDemand,
      source: 'MATERIAL_REQUEST',
      requestItemId: 'duplicate',
      requestItem: {
        materialId: steel.id,
        unit: 'kg',
        request: { companyId: 'company', projectId: 'project' },
      },
    };
    tx.materialDemand.findMany.mockResolvedValue([
      activeDemand,
      requestDemand,
      requestDemand,
      { ...activeDemand, fulfilledQuantity: d('20') },
    ]);
    tx.inventoryStock.findMany.mockResolvedValue([
      {
        batch: { material: steel },
        usableQuantity: d('12.001'),
        projectAllocations: [
          { projectId: 'project', quantity: d('3') },
          { projectId: 'other', quantity: d('2') },
        ],
        reservations: [{ quantity: d('4') }],
      },
      {
        batch: { material: steel },
        usableQuantity: d('2'),
        projectAllocations: [],
        reservations: [{ quantity: d('3') }],
      },
      {
        batch: { material: steel },
        usableQuantity: d('20'),
        projectAllocations: [],
        reservations: [{ quantity: d('-1') }],
      },
    ]);
    const report = await service.materials('user', 'project', period);
    expect(report.requested).toMatchObject({
      excludedRecords: 1,
      values: [
        { materialId: pipes.id, value: '1', unit: 'piece' },
        { materialId: steel.id, value: '5.003', unit: 'kg' },
      ],
    });
    expect(report.demand.required).toMatchObject({
      excludedRecords: 3,
      values: [{ value: '12.001' }],
    });
    expect(report.demand.remaining.values).toMatchObject([
      { value: '10', dimensions: { source: 'MANUAL' } },
    ]);
    expect(report.currentInventory.available).toMatchObject({
      excludedRecords: 1,
      values: [{ value: '3.001' }],
    });
    expect(report.currentInventory.allocated.values).toMatchObject([
      { value: '3' },
    ]);
  });

  it('separates issued currency values, validated receipts and advisory options', async () => {
    const order = {
      material: steel,
      unit: 'kg',
      unitPrice: d('9999999999999999.99'),
      orderedQuantity: d('999999999999999.999'),
      purchaseOrder: { currencyCode: 'USD' },
    };
    tx.purchaseOrderItem.findMany.mockResolvedValue([
      order,
      {
        ...order,
        unitPrice: d('2.21'),
        orderedQuantity: d('1.003'),
        purchaseOrder: { currencyCode: 'ILS' },
      },
    ]);
    const receipt = {
      receivedAt: new Date('2026-11-05'),
      receivedQuantity: d('1.002'),
      purchaseOrderId: 'order',
      materialBatch: { materialId: 'steel', supplierId: 'supplier' },
      purchaseOrderItem: {
        unit: 'kg',
        material: steel,
        purchaseOrder: {
          id: 'order',
          issuedAt: new Date('2026-10-01'),
          supplierId: 'supplier',
        },
      },
    };
    tx.purchaseReceiptLine.findMany.mockResolvedValue([
      receipt,
      { ...receipt, purchaseOrderId: 'foreign' },
    ]);
    tx.optimizationOption.groupBy.mockResolvedValue([
      {
        optionType: 'TRANSFER',
        remainingQuantity: d('0'),
        _count: { _all: 2 },
      },
      {
        optionType: 'PURCHASE',
        remainingQuantity: d('1'),
        _count: { _all: 1 },
      },
    ]);
    const result = await service.overview('user', 'project', period);
    const scaled = 999999999999999999n * 999999999999999999n;
    const exact =
      scaled / 100000n + '.' + (scaled % 100000n).toString().padStart(5, '0');
    expect(result.procurement.orderedValue.values).toMatchObject([
      { unit: 'ILS', materialUnit: 'kg', value: '2.21663' },
      { unit: 'USD', materialUnit: 'kg', value: exact },
    ]);
    expect(result.procurement.received).toMatchObject({
      excludedRecords: 1,
      values: [{ value: '1.002' }],
    });
    expect(result.recommendations.values).toEqual([
      { optionType: 'TRANSFER', complete: 2, partial: 0 },
      { optionType: 'PURCHASE', complete: 0, partial: 1 },
      { optionType: 'MIXED', complete: 0, partial: 0 },
    ]);
    expect(result.estimatedSavings.status).toBe('NOT_MEASURABLE');
  });

  it('uses authorized locations and half-open periods, retaining one assessment per location and horizon', async () => {
    const assessment = {
      id: 'new',
      locationId: 'location',
      material: steel,
      planningHorizonDays: 30,
      assessmentDate: new Date('2026-11-04'),
      surplusQuantity: d('1'),
      shortageQuantity: d('0'),
    };
    tx.surplusAssessment.findMany.mockResolvedValue([
      assessment,
      { ...assessment, id: 'old' },
      { ...assessment, id: 'horizon', planningHorizonDays: 10 },
    ]);
    const result = await service.materials('user', 'project', {
      ...period,
      materialId: steel.id,
    });
    expect(result.assessments.values.map(({ id }) => id)).toEqual([
      'new',
      'horizon',
    ]);
    expect(authorize).toHaveBeenCalledWith('user', 'analytics.read', {
      companyId: 'company',
      projectId: 'project',
    });
    expect(tx.surplusAssessment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          companyId: 'company',
          materialId: steel.id,
          assessmentDate: {
            gte: new Date('2026-11-01'),
            lt: new Date('2026-11-30'),
          },
          location: {
            companyId: 'company',
            OR: [
              { warehouseId: null, site: { projectId: 'project' } },
              {
                siteId: null,
                warehouse: {
                  companyId: 'company',
                  projectId: 'project',
                  warehouseType: 'PROJECT',
                },
              },
            ],
          },
        }),
      }),
    );
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'RepeatableRead',
    });
  });

  it('reports completed recovery and recycling without inferring environmental or purchase savings', async () => {
    const recovery = {
      quantity: d('4.002'),
      recoveryType: 'ALTERNATIVE_USE',
      inventoryStockId: 'stock',
      damageAssessment: {
        damageReport: { inventoryStockId: 'stock', companyId: 'company' },
      },
      inventoryStock: { batch: { material: steel } },
    };
    tx.materialRecovery.findMany.mockResolvedValue([
      recovery,
      { ...recovery, inventoryStockId: 'other' },
    ]);
    tx.wasteRecord.findMany.mockResolvedValue([
      {
        ...recovery,
        quantity: d('1.005'),
        wasteType: 'RECYCLING',
        damageAssessment: null,
      },
    ]);
    const result = await service.sustainability('user', 'project', period);
    expect(result.recovery).toMatchObject({
      excludedRecords: 1,
      values: [
        { value: '4.002', dimensions: { recoveryType: 'ALTERNATIVE_USE' } },
      ],
    });
    expect(result.waste.values).toMatchObject([
      { value: '1.005', dimensions: { wasteType: 'RECYCLING' } },
    ]);
    expect(result.carbonSavings).toEqual({
      status: 'NOT_MEASURABLE',
      reason: 'NO_VERIFIED_EMISSION_FACTORS_OR_COUNTERFACTUAL_BASELINE',
    });
    expect(result.avoidedProcurement.status).toBe('NOT_MEASURABLE');
  });

  it('does not run report reads after scope denial or invalid dates', async () => {
    authorize.mockRejectedValue(new Error('Denied'));
    await expect(service.materials('user', 'project', period)).rejects.toThrow(
      'Denied',
    );
    await expect(
      service.materials('user', 'project', {
        from: '2026-11-30',
        to: '2026-11-30',
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
