import { ForbiddenException } from '@nestjs/common';
import { compareRecommendations } from '../what-if-simulation/what-if-comparison.js';
import type { SimulationOverrides } from './transfer-purchase-optimization.service.js';
import { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthorizationService } from '../auth/authorization.service.js';
import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import {
  OsrmRoutingProvider,
  isPoint,
  type Point,
} from './routing.provider.js';
import { TransferPurchaseOptimizationService } from './transfer-purchase-optimization.service.js';

// Synthetic test fixtures only. These locations, prices, and commitments are fictional.
const decimal = (value: number) => new Prisma.Decimal(value);
const scope = {
  companyId: 'synthetic-company',
  projectId: 'synthetic-project',
  siteId: 'synthetic-site',
};
const destination = [46.7, 24.7] as const;
const closeStock = [46.71, 24.71] as const;
const farStock = [46.78, 24.76] as const;
const earlySupplier = [46.73, 24.72] as const;
const lateSupplier = [46.72, 24.71] as const;
const deadline = '2030-01-15T12:00:00Z';

function setup(
  overrides: {
    farFixed?: number;
    farPerKm?: number;
    missingFarRoute?: boolean;
    deadlineOverride?: string;
  } = {},
) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2030-01-15T08:00:00Z'));
  const location = (id: string, point: Point) => ({
    id,
    companyId: scope.companyId,
    longitude: decimal(point[0]),
    latitude: decimal(point[1]),
    verifiedAt: new Date('2029-12-01Z'),
    verifiedById: 'synthetic-verifier',
    revokedAt: null,
    timeZone: 'Asia/Riyadh',
  });
  const stock = (id: string, point: Point, quantity: number) => ({
    id,
    batchId: id + '-batch',
    usableQuantity: decimal(quantity),
    batch: { expiresAt: null },
    projectAllocations: [],
    reservations: [],
    location: {
      site: null,
      warehouse: {
        warehouseType: 'PROJECT',
        companyId: scope.companyId,
        projectId: scope.projectId,
        isActive: true,
      },
      fulfillmentLocation: location(id, point),
    },
  });
  const commitment = (
    id: string,
    point: Point,
    quantity: number,
    readyAt: string,
    price: number,
  ) => ({
    id,
    remainingQuantity: decimal(quantity),
    procurementLines: [],    confirmedQuantity: decimal(quantity),
    readyAt: new Date(readyAt),
    expiresAt: new Date('2030-01-16T00:00:00Z'),
    quotation: {
      validUntil: new Date('2030-01-16T00:00:00Z'),
      offerId: id + '-offer',
      offer: { supplierId: id, minimumOrderQuantity: decimal(1) },
      dispatchLocation: { ...location(id, point), supplierId: id },
      currencyCode: 'SAR',
      unitPrice: decimal(price),
      minimumQuantity: decimal(1),
      handlingFee: decimal(0),
      deliveryFee: decimal(0),
      deliveryIncludesTransport: false,
    },
  });
  const rate = (id: string, fixed: number, perKm: number) => ({
    id: id + '-rate',
    originId: id,
    destinationId: 'destination',
    effectiveFrom: new Date('2029-12-01Z'),
    capacityQuantity: decimal(10),
    fixedChargePerTrip: decimal(fixed),
    chargePerKilometer: decimal(perKm),
    handlingPerUnit: decimal(0),
    deliveryChargePerTrip: decimal(0),
    handlingSeconds: 60,
    vehicleProfile: 'truck',
  });
  const db = {
    reservation: {
      aggregate: vi.fn().mockResolvedValue({ _sum: { quantity: null } }),
    },
    materialRequestItem: {
      findFirst: vi.fn().mockResolvedValue({
        materialId: 'synthetic-material',
        material: { isActive:true, baseUnit: 'kg', category:{isActive:true,categoryAttributes:[]}, materialAttributeValues:[] },
        unit: 'kg',
        materialDemands: [], requestedQuantity: decimal(7),
        request: {
          status: 'SUBMITTED',
          ...scope,
          site: {status:'ACTIVE', projectId: scope.projectId, project: { status:'ACTIVE', companyId: scope.companyId },
            fulfillmentLocation: location('destination', destination),
          },
        },
      }),
    },
    matchResult: {
      findFirst: vi.fn().mockResolvedValue({
        id: 'synthetic-match',
        matchCandidates: [
          { inventoryStockId: 'close', explanation:{materialMatch:'EXACT',mandatoryTechnicalPassed:true,technicalRequirementsChecked:true}, eligibleQuantity: decimal(3) },
          { inventoryStockId: 'far', explanation:{materialMatch:'EXACT',mandatoryTechnicalPassed:true,technicalRequirementsChecked:true}, eligibleQuantity: decimal(5) },
        ],
      }),
    },
    inventoryStock: {
      findMany: vi
        .fn()
        .mockResolvedValue([
          stock('close', closeStock, 3),
          stock('far', farStock, 5),
        ]),
    },
    supplierQuantityCommitment: {
      findMany: vi
        .fn()
        .mockResolvedValue([
          commitment('early', earlySupplier, 4, '2030-01-15T09:00:00Z', 2),
          commitment('late', lateSupplier, 10, '2030-01-15T13:00:00Z', 0.5),
        ]),
    },
    fulfillmentRate: {
      findMany: vi
        .fn()
        .mockResolvedValue([
          rate('close', 20, 1),
          rate('far', overrides.farFixed ?? 5, overrides.farPerKm ?? 1),
          rate('early', 3, 2),
          rate('late', 0, 0),
        ]),
    },
    optimizationRun: {
      create: vi.fn().mockResolvedValue({ id: 'synthetic-run' }),
    },
  };
  const routes = [
    { point: closeStock, distance: 2_000, duration: 120 },
    { point: farStock, distance: 10_000, duration: 600 },
    { point: earlySupplier, distance: 4_000, duration: 240 },
    { point: lateSupplier, distance: 1_000, duration: 90 },
  ];
  const fetchRoute = vi.fn(async (url: URL) => {
    const pair = url.pathname.split('/').at(-1);
    const route = routes.find(
      ({ point }) => pair === point.join(',') + ';' + destination.join(','),
    );
    if (!route || (overrides.missingFarRoute && route.point === farStock))
      return Response.json({ code: 'NoRoute' });
    return Response.json({
      code: 'Ok',
      routes: [
        {
          distance: route.distance,
          duration: route.duration,
          geometry: {
            type: 'LineString',
            coordinates: [route.point, destination],
          },
        },
      ],
    });
  });
  vi.stubGlobal('fetch', fetchRoute);
  const adapter = new OsrmRoutingProvider(
    new ConfigService({
      OPTIMIZATION_OSRM_URL: 'https://synthetic-osrm.example.test',
      OPTIMIZATION_OSRM_PROFILE: 'truck',
    }),
  );
  const assertPermission = vi.fn();
  const transaction = vi.fn(async (callback) => callback(db));
  const service = new TransferPurchaseOptimizationService(
    { ...db, $transaction: transaction } as unknown as PrismaService,
    { assertPermission } as unknown as AuthorizationService,
    adapter,
  );
  return {
    db,
    transaction,
    assertPermission,
    simulate: (scenarios: { name: string; overrides: SimulationOverrides }[]) =>
      service.simulate('synthetic-request', 'synthetic-user', scope, {
        currencyCode: 'SAR',
        deadline,
        scenarios,
      }),
    run: () =>
      service.run('synthetic-request', 'synthetic-user', scope, {
        currencyCode: 'SAR',
        deadline: overrides.deadlineOverride ?? deadline,
      }),
    fetchRoute,
  };
}

describe('synthetic location-aware optimization through the OSRM adapter', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('uses each origin route, excludes the cheaper late supplier, and returns ranked map-ready plans', async () => {
    const { run, fetchRoute } = setup();
    const result = await run();
    expect(result.destination).toEqual(destination);
    expect(result.mapCandidates.map((pin) => pin.sourceId)).toEqual([
      'early',
      'late',
      'close',
      'far',
    ]);
    expect(result.mapCandidates).toContainEqual({
      sourceId: 'late',
      type: 'PURCHASE',
      coordinates: lateSupplier,
      status: 'EXCLUDED',
      reasonCode: 'MISSES_DEADLINE',
    });
    expect(result.recommendedCategory).toBe('MIXED');
    expect(result.plans[0]).toMatchObject({
      category: 'MIXED',
      totalCost: '30',
      transferQuantity: '5',
      purchaseQuantity: '2',
      remaining: '0',
      completionAt: '2030-01-15T09:05:00.000Z',
    });
    expect(result.plans[0].shipments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: 'far',
          quantity: '5',
          route: expect.objectContaining({
            distanceMeters: 10000,
            durationSeconds: 600,
          }),
          costs: {
            purchase: '0',
            transport: '15',
            handling: '0',
            delivery: '0',
          },
        }),
        expect.objectContaining({
          sourceId: 'early',
          quantity: '2',
          route: expect.objectContaining({
            distanceMeters: 4000,
            durationSeconds: 240,
          }),
          costs: {
            purchase: '4',
            transport: '11',
            handling: '0',
            delivery: '0',
          },
        }),
      ]),
    );
    expect(result.plans).toContainEqual(
      expect.objectContaining({ category: 'TRANSFER', totalCost: '37' }),
    );
    expect(result.comparison).toContainEqual({
      category: 'PURCHASE',
      status: 'INFEASIBLE',
    });
    const shipmentList = result.plans.flatMap((plan) => plan.shipments);
    expect(shipmentList.some((line) => line.sourceId === 'late')).toBe(false);
    for (const line of shipmentList) {
      expect(line.route.geometry.type).toBe('LineString');
      expect(line.route.geometry.coordinates.every(isPoint)).toBe(true);
      expect(line.route.geometry.coordinates).toEqual([
        line.origin,
        destination,
      ]);
    }
    expect(fetchRoute.mock.calls.map(([url]) => url.pathname)).toEqual([
      '/route/v1/truck/46.71,24.71;46.7,24.7',
      '/route/v1/truck/46.78,24.76;46.7,24.7',
      '/route/v1/truck/46.73,24.72;46.7,24.7',
      '/route/v1/truck/46.72,24.71;46.7,24.7',
    ]);
  });

  it.each([{ farFixed: 20 }, { farPerKm: 3 }])(
    'changes the winning sources when a transport charge increases (%j)',
    async (overrides) => {
      const result = await setup(overrides).run();
      expect(result.plans[0]).toMatchObject({
        category: 'MIXED',
        totalCost: '41',
        transferQuantity: '3',
        purchaseQuantity: '4',
      });
      expect(
        result.plans[0].shipments.map((line) => line.sourceId).sort(),
      ).toEqual(['close', 'early']);
    },
  );

  it('marks the missing route unverified and selects only verified shipments', async () => {
    const result = await setup({ missingFarRoute: true }).run();
    expect(result.mapCandidates).toContainEqual({
      sourceId: 'far',
      type: 'TRANSFER',
      coordinates: farStock,
      status: 'UNVERIFIED',
      reasonCode: 'ROUTING_UNAVAILABLE',
    });
    expect(result.warnings).toContainEqual({
      id: 'far',
      code: 'ROUTING_UNAVAILABLE',
    });
    expect(result.plans[0]).toMatchObject({
      category: 'MIXED',
      totalCost: '41',
    });
    expect(
      result.plans
        .flatMap((plan) => plan.shipments)
        .some((line) => line.sourceId === 'far'),
    ).toBe(false);
  });

  it('selects the previously late supplier when only the deadline is relaxed', async () => {
    const result = await setup({
      deadlineOverride: '2030-01-15T14:00:00Z',
    }).run();
    expect(result.recommendedCategory).toBe('PURCHASE');
    expect(result.plans[0]).toMatchObject({
      totalCost: '3.5',
      purchaseQuantity: '7',
      completionAt: '2030-01-15T13:02:30.000Z',
    });
    expect(result.plans[0].shipments).toEqual([
      expect.objectContaining({
        sourceId: 'late',
        route: expect.objectContaining({
          distanceMeters: 1000,
          durationSeconds: 90,
        }),
      }),
    ]);
  });
});

describe('what-if scenarios over one authorized synthetic snapshot', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  it('compares simultaneous and independent overrides without writing or fetching a second snapshot', async () => {
    const { simulate, db, fetchRoute } = setup();
    const result = await simulate([
      { name: 'unchanged', overrides: {} },
      {
        name: 'higher quote',
        overrides: { sources: [{ sourceId: 'early', unitPrice: '8' }] },
      },
      {
        name: 'lower quote',
        overrides: { sources: [{ sourceId: 'early', unitPrice: '0.555' }] },
      },
      {
        name: 'higher freight',
        overrides: {
          sources: [
            {
              sourceId: 'far',
              fixedChargePerTrip: '20',
              chargePerKilometer: '3',
            },
          ],
        },
      },
      {
        name: 'reduced supply',
        overrides: {
          requiredQuantity: '9.001',
          sources: [
            { sourceId: 'far', maxQuantity: '1.111' },
            { sourceId: 'early', maxQuantity: '1.222' },
          ],
        },
      },
      {
        name: 'no supply',
        overrides: {
          sources: ['close', 'far', 'early', 'late'].map((sourceId) => ({
            sourceId,
            exclude: true,
          })),
        },
      },
      {
        name: 'earlier dispatch',
        overrides: {
          sources: [{ sourceId: 'late', readyAt: '2030-01-15T08:00:00Z' }],
        },
      },
      {
        name: 'later dispatch',
        overrides: {
          sources: [{ sourceId: 'early', readyAt: '2030-01-15T12:05:00Z' }],
        },
      },
    ]);
    expect(result.baseline.plans[0]).toMatchObject({
      category: 'MIXED',
      totalCost: '30',
    });
    expect(result.scenarios[0].result).toEqual(result.baseline);
    expect(result.scenarios[1].result.plans[0]).toMatchObject({
      category: 'TRANSFER',
      totalCost: '37',
    });
    expect(result.scenarios[2].result.plans[0]).toMatchObject({
      category: 'MIXED',
      totalCost: '27.11',
    });
    expect(result.scenarios[3].result.plans[0]).toMatchObject({
      category: 'MIXED',
      totalCost: '41',
    });
    expect(result.scenarios[4].result.plans[0]).toMatchObject({
      category: 'PARTIAL',
      remaining: '3.668',
    });
    expect(result.scenarios[5].result).toMatchObject({
      outcome: 'INFEASIBLE',
      plans: [],
    });
    expect(result.scenarios[6].result.plans[0]).toMatchObject({
      category: 'PURCHASE',
      totalCost: '3.5',
    });
    expect(result.scenarios[7].result.plans[0]).toMatchObject({
      category: 'TRANSFER',
    });
    expect(
      result.scenarios[2].result.plans[0].shipments[0].route.geometry.type,
    ).toBe('LineString');
    expect(db.materialRequestItem.findFirst).toHaveBeenCalledTimes(1);
    expect(db.inventoryStock.findMany).toHaveBeenCalledTimes(1);
    expect(db.supplierQuantityCommitment.findMany).toHaveBeenCalledTimes(1);
    expect(db.optimizationRun.create).not.toHaveBeenCalled();
    expect(fetchRoute).toHaveBeenCalledTimes(4);
    expect(
      compareRecommendations(result.baseline, result.scenarios[0].result).cost,
    ).toMatchObject({ absolute: '0', percentage: '0' });
    expect(
      compareRecommendations(result.baseline, result.scenarios[4].result).cost
        .reason,
    ).toBe('REQUIRED_QUANTITY_CHANGED');
    expect(
      compareRecommendations(result.baseline, {
        ...result.baseline,
        solverStatus: 'LIMIT',
      }).cost.reason,
    ).toBe('SEARCH_LIMIT');
  });

  it('recomputes deadlines and reports selected-source and shipment arrival changes', async () => {
    const { simulate } = setup();
    const { baseline, scenarios } = await simulate([
      { name: 'tight', overrides: { deadline: '2030-01-15T08:05:00Z' } },
      {
        name: 'delay',
        overrides: {
          sources: [{ sourceId: 'early', readyAt: '2030-01-15T10:00:00Z' }],
        },
      },
    ]);
    expect(scenarios[0].result.outcome).toBe('PARTIAL');
    expect(
      compareRecommendations(baseline, scenarios[0].result).sources.removed,
    ).toHaveLength(2);
    expect(
      compareRecommendations(baseline, scenarios[1].result).delivery
        .completionChangeSeconds,
    ).toBe(3600);
  });

  it.each([
    { sources: [{ sourceId: 'unknown', exclude: true }] },
    { sources: [{ sourceId: 'early', maxQuantity: '999' }] },
    { sources: [{ sourceId: 'early', exclude: true, unitPrice: '1' }] },
    {
      sources: [
        { sourceId: 'early', exclude: true },
        { sourceId: 'early', maxQuantity: '1' },
      ],
    },
    { sources: [{ sourceId: 'close', unitPrice: '2' }] },
    { sources: [{ sourceId: 'early', readyAt: '2031-01-01T00:00:00Z' }] },
  ])('rejects inconsistent overrides %j', async (overrides) => {
    const { simulate, db } = setup();
    await expect(
      simulate([{ name: 'invalid', overrides }]),
    ).rejects.toMatchObject({ status: 400 });
    expect(db.optimizationRun.create).not.toHaveBeenCalled();
  });

  it('neither routes nor exposes a denied supplier and rejects overrides of that source', async () => {
    const { simulate, fetchRoute, assertPermission } = setup();
    assertPermission.mockImplementation(async (_user, _permission, scope) => {
      if (!scope.projectId) throw new ForbiddenException();
    });
    const { baseline } = await simulate([{ name: 'unchanged', overrides: {} }]);
    expect(baseline.mapCandidates.map((pin) => pin.sourceId)).toEqual([
      'close',
      'far',
    ]);
    expect(fetchRoute).toHaveBeenCalledTimes(2);
    await expect(
      simulate([
        {
          name: 'denied',
          overrides: { sources: [{ sourceId: 'early', exclude: true }] },
        },
      ]),
    ).rejects.toThrow('Scenario source is unavailable');
  });

  it('keeps the solver LIMIT when a real snapshot exceeds the candidate bound', async () => {
    const { db, simulate } = setup();
    const [stock] = await db.inventoryStock.findMany();
    const stocks = Array.from({ length: 201 }, (_, index) => ({
      ...stock,
      id: 'synthetic-stock-' + index,
    }));
    db.inventoryStock.findMany.mockResolvedValue(stocks);
    db.matchResult.findFirst.mockResolvedValue({
      id: 'synthetic-limited-match',
      matchCandidates: stocks.map((source) => ({
        inventoryStockId: source.id,
        explanation:{materialMatch:'EXACT',mandatoryTechnicalPassed:true,technicalRequirementsChecked:true}, eligibleQuantity: decimal(3),
      })),
    });
    const { baseline, scenarios } = await simulate([
      { name: 'unchanged', overrides: {} },
    ]);
    expect(baseline).toMatchObject({
      solverStatus: 'LIMIT',
      outcome: 'UNVERIFIED',
      recommendedCategory: null,
    });
    expect(scenarios[0].result).toEqual(baseline);
    expect(
      compareRecommendations(baseline, scenarios[0].result).cost,
    ).toMatchObject({
      comparable: false,
      reason: 'SEARCH_LIMIT',
      absolute: null,
    });
  });

  it('matches an independent milliquantity oracle after simultaneous stock and freight changes', async () => {
    const { simulate, transaction } = setup();
    const { scenarios } = await simulate([
      {
        name: 'fractional transfer',
        overrides: {
          requiredQuantity: '0.005',
          sources: [
            { sourceId: 'close', maxQuantity: '0.003' },
            {
              sourceId: 'far',
              maxQuantity: '0.004',
              fixedChargePerTrip: '2.275',
              chargePerKilometer: '0.125',
            },
          ],
        },
      },
    ]);
    let lowest = Infinity;
    for (let near = 0; near <= 3; near++) {
      for (let far = 0; far <= 4; far++) {
        if (near + far !== 5) continue;
        const costMills =
          (near > 0 ? 22000 : 0) + (far > 0 ? 2275 + 10 * 125 : 0);
        lowest = Math.min(lowest, costMills);
      }
    }
    expect(scenarios[0].result.plans[0]).toMatchObject({
      category: 'TRANSFER',
      totalCost: new Prisma.Decimal(lowest).div(1000).toString(),
      transferQuantity: '0.005',
      remaining: '0',
    });
    expect(transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function), {
      isolationLevel: 'RepeatableRead',
    });
  });

  it('reports when previously visible sources leave the candidate set', async () => {
    const { simulate } = setup();
    const { baseline, scenarios } = await simulate([
      { name: 'no demand', overrides: { requiredQuantity: '0' } },
    ]);
    expect(scenarios[0].result).toMatchObject({
      outcome: 'NO_FULFILLMENT_REQUIRED',
      mapCandidates: [],
    });
    expect(
      compareRecommendations(baseline, scenarios[0].result).candidateChanges,
    ).toEqual(
      baseline.mapCandidates.map(({ sourceId, type }) => ({
        sourceId,
        type,
        status: 'NOT_EVALUATED',
        reasonCode: null,
      })),
    );
  });
});
