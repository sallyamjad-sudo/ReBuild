import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthorizationService } from '../auth/authorization.service.js';
import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { RoutingProvider } from './routing.provider.js';
import { TransferPurchaseOptimizationService } from './transfer-purchase-optimization.service.js';

const decimal = (value: number) => new Prisma.Decimal(value);
const scope = { companyId: 'company', projectId: 'project', siteId: 'site' };
const verified = {
  companyId: scope.companyId,
  latitude: decimal(2),
  longitude: decimal(1),
  verifiedAt: new Date(0),
  revokedAt: null,
  verifiedById: 'verifier',
  timeZone: 'UTC',
};
const route = {
  distanceMeters: 1000,
  durationSeconds: 1,
  geometry: {
    type: 'LineString',
    coordinates: [
      [1, 2],
      [3, 4],
    ],
  },
};

function fixture(charge: Prisma.Decimal | null) {
  const destination = { ...verified, id: 'destination' };
  const origin = {
    ...verified,
    id: 'origin',
    longitude: decimal(3),
    latitude: decimal(4),
  };
  const create = vi.fn().mockResolvedValue({ id: 'run' });
  const findRun = vi.fn();
  const findLocations = vi.fn().mockResolvedValue([]);
  const quantityWrites = vi.fn();
  const supplyWrites = {
    create: quantityWrites,
    update: quantityWrites,
    updateMany: quantityWrites,
    delete: quantityWrites,
  };
  const findStock = vi.fn().mockResolvedValue([
    {
      id: 'stock',
      batchId: 'batch',
      usableQuantity: decimal(10),
      batch: { expiresAt: null },
      projectAllocations: [{ quantity: decimal(4) }],
      reservations: [{ quantity: decimal(3) }],
      location: {
        fulfillmentLocation: origin,
        site: null,
        warehouse: {
          id: 'warehouse',
          warehouseType: 'PROJECT',
          companyId: 'company',
          projectId: 'project',
          isActive: true,
        },
      },
    },
  ]);
  const prisma = {
    materialRequestItem: {
      findFirst: vi.fn().mockResolvedValue({
        materialId: 'material',
        material: { baseUnit: 'kg' },
        requestedQuantity: decimal(5),
        unit: 'kg',
        request: {
          ...scope,
          site: {
            projectId: scope.projectId,
            project: { companyId: scope.companyId },
            fulfillmentLocation: destination,
          },
        },
      }),
    },
    matchResult: {
      findFirst: vi.fn().mockResolvedValue({
        id: 'match',
        matchCandidates: [
          { inventoryStockId: 'stock', eligibleQuantity: decimal(10) },
        ],
      }),
    },
    fulfillmentRate: {
      findMany: vi.fn().mockResolvedValue([
        {
          id: 'rate',
          effectiveFrom: new Date(0),
          capacityQuantity: decimal(10),
          fixedChargePerTrip: charge,
          chargePerKilometer: decimal(2),
          handlingPerUnit: decimal(1),
          deliveryChargePerTrip: decimal(0),
          handlingSeconds: 10,
          vehicleProfile: 'truck',
          originId: null,
          destinationId: null,
        },
      ]),
    },
    inventoryStock: { findMany: findStock, ...supplyWrites },
    reservation: supplyWrites,
    projectAllocation: supplyWrites,
    supplierQuantityCommitment: {
      ...supplyWrites,
      findMany: vi.fn().mockResolvedValue([
        {
          id: 'commitment',
          remainingQuantity: decimal(2),
          confirmedQuantity: decimal(2),
          readyAt: new Date(0),
          quotation: {
            offerId: 'offer',
            offer: { supplierId: 'supplier', minimumOrderQuantity: decimal(1) },
            dispatchLocation: {
              ...origin,
              id: 'dispatch',
              supplierId: 'supplier',
            },
            currencyCode: 'SAR',
            unitPrice: decimal(5),
            minimumQuantity: decimal(1),
            handlingFee: decimal(0),
            deliveryFee: decimal(2),
            deliveryIncludesTransport: true,
          },
        },
      ]),
    },
    optimizationRun: { create, findFirst: findRun },
    fulfillmentLocation: { findMany: findLocations },
  };
  const getRoute = vi.fn().mockResolvedValue(route);
  const assertPermission = vi.fn();
  const service = new TransferPurchaseOptimizationService(
    prisma as unknown as PrismaService,
    { assertPermission } as unknown as AuthorizationService,
    { getRoute } as unknown as RoutingProvider,
  );
  const run = () =>
    service.run('request-item', 'user', scope, {
      currencyCode: 'SAR',
      deadline: '2099-01-01T00:00:00Z',
    });
  return {
    run,
    read: () => service.read('request-item', 'run', 'user', scope),
    findRun,
    findLocations,
    quantityWrites,
    create,
    findStock,
    getRoute,
    assertPermission,
    findCommitments: prisma.supplierQuantityCommitment.findMany,
    findRates: prisma.fulfillmentRate.findMany,
  };
}

describe('optimization input and persistence adapters', () => {
  it('rechecks reservations and allocations and persists a mixed recommendation', async () => {
    const { run, create, findStock } = fixture(decimal(1));
    const response = await run();
    expect(response.recommendedCategory).toBe('MIXED');
    expect(response.plans[0]).toMatchObject({
      transferQuantity: '3',
      purchaseQuantity: '2',
      totalCost: '18',
      remaining: '0',
    });
    expect(findStock).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          reservations: {
            where: expect.objectContaining({
              status: 'ACTIVE',
              projectAllocationId: null,
            }),
          },
        }),
      }),
    );
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          optimizationOptions: {
            create: expect.arrayContaining([
              expect.objectContaining({
                isRecommended: true,
                sourceLines: {
                  create: expect.arrayContaining([
                    expect.objectContaining({
                      inventoryStockId: 'stock',
                      quantity: decimal(3),
                    }),
                    expect.objectContaining({
                      supplierCommitmentId: 'commitment',
                      quantity: decimal(2),
                    }),
                  ]),
                },
              }),
            ]),
          },
        }),
      }),
    );
  });

  it('excludes unknown transfer charges while retaining known purchase costs', async () => {
    const { run } = fixture(null);
    const response = await run();
    expect(response.outcome).toBe('UNVERIFIED');
    expect(response.warnings).toContainEqual({
      id: 'stock',
      code: 'CHARGE_UNKNOWN',
    });
    expect(response.plans[0]).toMatchObject({
      category: 'PARTIAL',
      purchaseQuantity: '2',
      totalCost: '12',
    });
  });

  it('reports unavailable routing without a precise delivered cost', async () => {
    const { run, getRoute } = fixture(decimal(1));
    getRoute.mockResolvedValue(null);
    const response = await run();
    expect(response.recommendedCategory).toBeNull();
    expect(response.plans).toEqual([]);
    expect(response.warnings).toContainEqual({
      id: 'stock',
      code: 'ROUTING_UNAVAILABLE',
    });
  });

  it.each(['project', undefined])(
    'filters a denied source scope before routing (%s)',
    async (deniedProject) => {
      const { run, assertPermission, getRoute, findCommitments } = fixture(
        decimal(1),
      );
      assertPermission.mockImplementation(
        async (
          _user: string,
          _code: string,
          sourceScope: { projectId?: string },
        ) => {
          if (sourceScope.projectId === deniedProject)
            throw new ForbiddenException();
        },
      );
      const response = await run();
      expect(assertPermission).toHaveBeenCalledWith(
        'user',
        'optimization.run',
        { companyId: 'company' },
      );
      expect(assertPermission).toHaveBeenCalledWith(
        'user',
        'optimization.run',
        { companyId: 'company', projectId: 'project', siteId: undefined },
      );
      expect(getRoute).toHaveBeenCalledTimes(1);
      expect(response.plans[0].shipments[0].kind).toBe(
        deniedProject ? 'PURCHASE' : 'TRANSFER',
      );
      if (!deniedProject) expect(findCommitments).not.toHaveBeenCalled();
    },
  );

  it('uses an approved rate effective at supplier dispatch, including a future rate', async () => {
    const { run, findRates, findCommitments } = fixture(decimal(1));
    const [rate] = await findRates();
    const [commitment] = await findCommitments();
    const readyAt = new Date('2098-01-02T00:00:00Z');
    findCommitments.mockResolvedValue([{ ...commitment, readyAt }]);
    findRates.mockResolvedValue([
      { ...rate, effectiveUntil: readyAt },
      { ...rate, id: 'future-rate', effectiveFrom: readyAt },
    ]);
    const result = await run();
    expect(result.plans[0].shipments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'PURCHASE',
          rateId: 'future-rate',
          arrival: '2098-01-02T00:00:11.000Z',
        }),
      ]),
    );
  });

  it('propagates persistence failures instead of returning an unsaved recommendation', async () => {
    const { run, create } = fixture(decimal(1));
    create.mockRejectedValue(new Error('database write failed'));
    await expect(run()).rejects.toThrow('database write failed');
  });

  it('requires company scope for a central warehouse even with a project link', async () => {
    const { run, assertPermission, getRoute, findStock } = fixture(decimal(1));
    const [stock] = await findStock();
    findStock.mockResolvedValue([
      {
        ...stock,
        location: {
          ...stock.location,
          warehouse: { ...stock.location.warehouse, warehouseType: 'CENTRAL' },
        },
      },
    ]);
    assertPermission.mockImplementation(
      async (
        _user: string,
        _code: string,
        sourceScope: { projectId?: string },
      ) => {
        if (!sourceScope.projectId) throw new ForbiddenException();
      },
    );
    const result = await run();
    expect(result.plans).toEqual([]);
    expect(getRoute).not.toHaveBeenCalled();
  });

  it('reads back ranked plans from the recorded nested write without consuming supply', async () => {
    const { run, read, create, findRun, quantityWrites, assertPermission } =
      fixture(decimal(1));
    create.mockImplementation(async ({ data }) => {
      const persisted = structuredClone(
        JSON.parse(JSON.stringify(data.parameters)),
      );
      const options = data.optimizationOptions.create.map(
        (option: {
          sourceLines: {
            create: {
              sourceType: string;
              inventoryStockId?: string;
              supplierMaterialOfferId?: string;
            }[];
          };
        }) => ({
          sourceLines: option.sourceLines.create.map((line) => ({
            ...line,
            inventoryStock:
              line.inventoryStockId === 'stock'
                ? {
                    location: {
                      companyId: scope.companyId,
                      warehouse: {
                        companyId: scope.companyId,
                        projectId: scope.projectId,
                        warehouseType: 'PROJECT',
                      },
                    },
                  }
                : null,
            supplierMaterialOffer:
              line.supplierMaterialOfferId === 'offer'
                ? {
                    supplier: { companyId: scope.companyId },
                  }
                : null,
          })),
        }),
      );
      findRun.mockResolvedValue({
        parameters: persisted,
        optimizationOptions: options,
      });
      return { id: 'run' };
    });

    const created = await run();
    const saved = await read();
    expect(created.recommendedCategory).toBe('MIXED');
    expect(created.plans.length).toBeGreaterThan(1);
    expect(saved).toEqual({ ...created, mapCandidates: [] });
    expect(create).toHaveBeenCalledTimes(1);
    expect(findRun).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'run',
          requestItemId: 'request-item',
          companyId: scope.companyId,
          requestItem: { request: scope },
        }),
      }),
    );
    expect(assertPermission).toHaveBeenCalledWith('user', 'optimization.read', {
      companyId: scope.companyId,
    });
    expect(assertPermission).toHaveBeenCalledWith('user', 'optimization.read', {
      companyId: scope.companyId,
      projectId: scope.projectId,
      siteId: undefined,
    });
    expect(quantityWrites).not.toHaveBeenCalled();
  });

  it('never includes pins for sources outside the caller scope', async () => {
    const { run, assertPermission } = fixture(decimal(1));
    assertPermission.mockImplementation(
      async (_user: string, _code: string, source: { projectId?: string }) => {
        if (!source.projectId) throw new ForbiddenException();
      },
    );
    const result = await run();
    expect(result.mapCandidates.map((pin) => pin.sourceId)).toEqual(['stock']);
  });

  it('omits unverified coordinates even when the source is authorized', async () => {
    const { run, findStock } = fixture(decimal(1));
    const [stock] = await findStock();
    stock.location.fulfillmentLocation.verifiedAt = null;
    const result = await run();
    expect(result.warnings).toContainEqual({
      id: 'stock',
      code: 'ORIGIN_UNVERIFIED',
    });
    expect(result.mapCandidates.map((pin) => pin.sourceId)).toEqual([
      'commitment',
    ]);
  });

  it('reauthorizes stored pins without plan lines and omits revoked or unauthorized locations', async () => {
    const { read, findRun, findLocations, assertPermission } = fixture(
      decimal(1),
    );
    const coordinates = [1, 2];
    const pin = {
      sourceId: 'excluded',
      type: 'PURCHASE',
      status: 'UNVERIFIED',
      reasonCode: 'ROUTING_UNAVAILABLE',
      coordinates,
      locationId: 'dispatch',
      projectId: null,
      siteId: null,
    };
    findRun.mockResolvedValue({
      parameters: { mapCandidates: [pin] },
      optimizationOptions: [],
    });
    const location = {
      ...verified,
      id: 'dispatch',
      supplier: { companyId: scope.companyId },
    };
    findLocations.mockResolvedValue([location]);
    expect((await read()).mapCandidates).toEqual([
      {
        sourceId: 'excluded',
        type: 'PURCHASE',
        status: 'UNVERIFIED',
        reasonCode: 'ROUTING_UNAVAILABLE',
        coordinates,
      },
    ]);
    assertPermission.mockRejectedValueOnce(new ForbiddenException());
    expect((await read()).mapCandidates).toEqual([]);
    findLocations.mockResolvedValue([{ ...location, revokedAt: new Date() }]);
    expect((await read()).mapCandidates).toEqual([]);
  });
});
