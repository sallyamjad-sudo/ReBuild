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
    confirmedQuantity: decimal(quantity),
    readyAt: new Date(readyAt),
    quotation: {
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
        material: { baseUnit: 'kg' },
        unit: 'kg',
        requestedQuantity: decimal(7),
        request: {
          ...scope,
          site: {
            projectId: scope.projectId,
            project: { companyId: scope.companyId },
            fulfillmentLocation: location('destination', destination),
          },
        },
      }),
    },
    matchResult: {
      findFirst: vi.fn().mockResolvedValue({
        id: 'synthetic-match',
        matchCandidates: [
          { inventoryStockId: 'close', eligibleQuantity: decimal(3) },
          { inventoryStockId: 'far', eligibleQuantity: decimal(5) },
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
  const service = new TransferPurchaseOptimizationService(
    db as unknown as PrismaService,
    { assertPermission: vi.fn() } as unknown as AuthorizationService,
    adapter,
  );
  return {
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
 