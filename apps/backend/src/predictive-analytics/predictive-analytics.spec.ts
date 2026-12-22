import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import type { AuthorizationService } from '../auth/authorization.service.js';
import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { PredictiveAnalyticsService } from './predictive-analytics.service.js';
import {
  forecastRate, backtest,
  upperSeverity,
  weeklyAnomaly,
  weeklySeries,
} from './predictive-statistics.js';

const d = (value: string) => new Prisma.Decimal(value);
const start = new Date('2026-11-06T00:00:00Z');
const dates = [
  '2026-11-06',
  '2026-11-07',
  '2026-11-14',
  '2026-11-15',
  '2026-11-23',
  '2026-11-28',
];
const quantities = ['2.001', '3', '3', '2.001', '5.001', '15.003'];
const events = dates.map((date, index) => ({
  id: String(index),
  at: new Date(date),
  unit: 'kg',
  quantity: d(quantities[index]),
}));
const material = { id: 'material', baseUnit: 'kg', name: 'Synthetic steel' };

describe('Predictive statistical rules', () => {
  it('holds out the final week and withholds error for incomplete histories',()=>{
    expect(backtest(weeklySeries(events,'kg',start,5)).status).toBe('INSUFFICIENT_DATA');
    const held={...events[0],id:'held',at:new Date('2026-12-05Z'),quantity:d('8')};
    expect(backtest(weeklySeries([...events,held],'kg',start,5))).toMatchObject({
      predicted:'5.001',observed:'8',absoluteError:'2.999'});
  });

  it('uses equal-duration buckets and an exact median despite an outlier and irregular intervals', () => {
    const window = weeklySeries(events, 'kg', start, 4);
    expect(window.buckets.map(({ total }) => total.toFixed())).toEqual([
      '5.001',
      '5.001',
      '5.001',
      '15.003',
    ]);
    expect(forecastRate(window)?.toFixed()).toBe('5.001');
    expect(weeklyAnomaly(window).detection).toMatchObject({
      observed: '15.003',
      baseline: '5.001',
      severity: 'HIGH',
      sourceRecordIds: ['5'],
      baselineEventCount: 5,
    });
  });

  it('does not infer zero consumption from missing weeks or zero-value records', () => {
    const empty = weeklySeries([], 'kg', start, 4);
    expect(forecastRate(empty)).toBeNull();
    expect(weeklyAnomaly(empty).comparable).toBe(false);
    expect(
      forecastRate(weeklySeries(events.slice(0, 5), 'kg', start, 4)),
    ).toBeNull();
    const zeros = weeklySeries(
      events.map((row) => ({ ...row, quantity: d('0') })),
      'kg',
      start,
      4,
    );
    expect(zeros).toMatchObject({
      eventCount: 0,
      excludedEvents: 6,
      observedWeeks: 0,
    });
    expect(forecastRate(zeros)).toBeNull();
  });

  it('deduplicates identical IDs, rejects conflicts, and excludes invalid quantities, units and period end', () => {
    const data = [
      ...events,
      events[0],
      { ...events[1], quantity: d('7') },
      { ...events[0], id: 'unit', unit: 'box' },
      { ...events[0], id: 'invalid', quantity: d('-1') },
      { ...events[0], id: 'end', at: new Date('2026-12-04') },
    ];
    const result = weeklySeries(data, 'kg', start, 4);
    expect(result).toMatchObject({
      eventCount: 5,
      excludedEvents: 6,
      observedWeeks: 4,
    });
    expect(result.buckets[0].total.toFixed()).toBe('2.001');
    expect(forecastRate(result)).toBeNull();
  });

  it('tests exact inclusive thresholds without floating point or a zero baseline', () => {
    expect(upperSeverity(d('10.0019'), d('5.001'))).toBeNull();
    expect(upperSeverity(d('10.002'), d('5.001'))).toBe('MEDIUM');
    expect(upperSeverity(d('15.0029'), d('5.001'))).toBe('MEDIUM');
    expect(upperSeverity(d('15.003'), d('5.001'))).toBe('HIGH');
    expect(upperSeverity(d('15'), d('0'))).toBeNull();
  });
});

describe('PredictiveAnalyticsService', () => {
  const tx = {
    materialRequestItem: { findMany: vi.fn() },
    stockMovement: { findMany: vi.fn() },
    inventoryStock: { findMany: vi.fn() },
    supplierQuotation: { findMany: vi.fn() },
  };
  const authorize = vi.fn();
  const prisma = {
    project: {
      findUnique: vi.fn().mockResolvedValue({ companyId: 'company' }),
    },
    $transaction: vi.fn((read: (db: typeof tx) => unknown) => read(tx)),
  };
  const service = new PredictiveAnalyticsService(
    prisma as unknown as PrismaService,
    { assertPermission: authorize } as unknown as AuthorizationService,
  );

  beforeEach(() => {
    vi.clearAllMocks();
    authorize.mockReset();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-04T13:00:00Z'));
    for (const delegate of Object.values(tx))
      delegate.findMany.mockResolvedValue([]);
  });

  afterEach(() => vi.useRealTimers());

  function mockHistory() {
    tx.materialRequestItem.findMany.mockResolvedValue(
      events.map((row) => ({
        id: row.id,
        material,
        unit: row.unit,
        requestedQuantity: row.quantity,
        request: { createdAt: row.at },
      })),
    );
    tx.stockMovement.findMany.mockResolvedValue(
      events.map((row) => ({
        id: row.id,
        createdAt: row.at,
        quantity: row.quantity,
        batch: { material },
      })),
    );
  }

  it('forecasts compatible demand and issues, then applies verified current project stock', async () => {
    mockHistory();
    tx.inventoryStock.findMany.mockResolvedValue([
      {
        batch: { material },
        usableQuantity: d('10.001'),
        projectAllocations: [{ projectId: 'project', quantity: d('2') }],
        reservations: [{ quantity: d('1') }],
      },
    ]);
    const result = await service.forecast('user', 'project', {
      historyWeeks: '4',
      horizonDays: '14',
      materialId: 'material',
    });
    expect(result).toMatchObject({
      horizonDays: 14,
      materials: [
        {
          demand: {
            quantity: '10.002',
            evidence: { eventCount: 6, observedWeeks: 4 },
          },
          consumption: { quantity: '10.002' },
          currentAvailableQuantity: '7.001',
          depletion: {
            horizonShortageQuantity: '3.001',
            depletesWithinHorizon: true,
          },
        },
      ],
    });
    expect(authorize).toHaveBeenCalledWith(
      'user',
      'predictive-analytics.read',
      { companyId: 'company', projectId: 'project' },
    );
    expect(tx.stockMovement.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          movementType: 'ISSUE',
          destinationLocationId: null,
          batch: { materialId: 'material' },
          sourceLocation: expect.objectContaining({ companyId: 'company' }),
        }),
      }),
    );
    expect(tx.materialRequestItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          request: expect.objectContaining({
            companyId: 'company',
            projectId: 'project',
            status: { in: ['SUBMITTED', 'PARTIALLY_FULFILLED', 'FULFILLED'] },
            createdAt: { gte: start, lt: new Date('2026-12-04') },
          }),
        }),
      }),
    );
    await expect(
      service.forecast('user', 'project', {
        historyWeeks: '4',
        horizonDays: '90',
      }),
    ).resolves.toMatchObject({
      horizonDays: 90,
      materials: [{ demand: { quantity: '64.299' } }],
    });
  });

  it('withholds depletion when only part of recorded project stock can be validated', async () => {
    mockHistory();
    const valid = {
      batch: { material },
      usableQuantity: d('7'),
      projectAllocations: [],
      reservations: [],
    };
    tx.inventoryStock.findMany.mockResolvedValue([
      valid,
      { ...valid, usableQuantity: d('NaN') },
    ]);
    const result = await service.forecast('user', 'project', {
      historyWeeks: '4',
    });
    expect(result.materials).toMatchObject([
      {
        consumption: { status: 'ESTIMATED' },
        currentAvailableQuantity: null,
        stockEvidence: { validRows: 1, invalidRows: 1 },
        depletion: {
          status: 'INSUFFICIENT_DATA',
          reason: 'INCONSISTENT_PROJECT_STOCK_EVIDENCE',
        },
      },
    ]);
  });
  it('keeps different materials separate and reports absence of stock evidence', async () => {
    mockHistory();
    const requests = await tx.materialRequestItem.findMany();
    tx.materialRequestItem.findMany.mockResolvedValue([
      ...requests,
      {
        ...requests[0],
        id: 'pipe',
        material: { id: 'pipe', baseUnit: 'piece', name: 'Pipe' },
        unit: 'piece',
      },
    ]);
    const result = await service.forecast('user', 'project', {
      historyWeeks: '4',
      horizonDays: '1',
    });
    expect(result.materials).toMatchObject([
      {
        material: { id: 'material' },
        demand: { quantity: '0.714' },
        depletion: { status: 'INSUFFICIENT_DATA' },
      },
      { material: { id: 'pipe' }, demand: { status: 'INSUFFICIENT_DATA' } },
    ]);
  });

  it('compares current quotes by distinct suppliers and matching terms, and orders detections stably', async () => {
    mockHistory();
    const quote = (
      id: string,
      supplierId: string,
      price: string,
      currencyCode = 'USD',
      unit = 'kg',
    ) => ({
      id,
      unit,
      currencyCode,
      unitPrice: d(price),
      approvedAt: new Date('2026-12-01'),
      minimumQuantity: d('0'),
      handlingFee: d('1'),
      deliveryFee: d('2'),
      deliveryIncludesTransport: true,
      dispatchLocation: { supplierId },
      offer: { supplierId, minimumOrderQuantity: d('0'), material },
    });
    tx.supplierQuotation.findMany.mockResolvedValue([
      quote('high', 'one', '30.00'),
      quote('older', 'one', '100'),
      quote('base-a', 'two', '10'),
      quote('base-b', 'three', '10'),
      quote('base-c', 'four', '10'),
      quote('foreign-currency', 'five', '999', 'ILS'),
      quote('nonbase', 'six', '999', 'USD', 'box'),
      quote('invalid', 'seven', 'NaN'),
    ]);
    const result = await service.anomalies('user', 'project', {
      historyWeeks: '4',
    });
    expect(result.currentQuotationPrices).toEqual({
      status: 'EVALUATED',
      comparableOffers: 4,
    });
    expect(result.anomalies.map(({ type }) => type)).toEqual([
      'HIGH_QUOTED_UNIT_PRICE',
      'REQUEST_VOLUME_SPIKE',
      'STOCK_ISSUE_VOLUME_SPIKE',
    ]);
    expect(result.anomalies[0]).toMatchObject({
      observed: '30',
      baseline: '10',
      currencyCode: 'USD',
      severity: 'HIGH',
      sourceRecordIds: ['high'],
      baselineEventCount: 3,
    });
    expect(tx.supplierQuotation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          approvedAt: { lte: new Date() },
          validUntil: { gt: new Date() },
          offer: expect.objectContaining({
            supplier: { companyId: 'company', status: 'ACTIVE' },
          }),
        }),
      }),
    );
  });

  it('withholds quote reads from project-only users and distinguishes missing baselines', async () => {
    authorize.mockImplementation((_user, _permission, scope) => {
      if (!scope.projectId) throw new ForbiddenException();
    });
    const result = await service.anomalies('user', 'project', {});
    expect(result).toMatchObject({
      historicalActivity: { status: 'INSUFFICIENT_DATA' },
      currentQuotationPrices: { status: 'COMPANY_PERMISSION_REQUIRED' },
      anomalies: [],
    });
    expect(tx.supplierQuotation.findMany).not.toHaveBeenCalled();
    await expect(
      service.anomalies('user', 'project', { to: '2026-12-05' }),
    ).rejects.toMatchObject({ status: 400 });
  });
});
