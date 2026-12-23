import { SurplusShortageService } from '../surplus-shortage-demand/surplus-shortage.service.js';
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
  const covered = vi.fn().mockResolvedValue({ _sum: { quantity: null } });
  const prisma = {
    materialRequestItem: {
      findFirst: vi.fn().mockResolvedValue({
        materialId: 'material',
        material: {
          isActive: true,
          baseUnit: 'kg',
          category: { isActive: true, categoryAttributes: [] },
          materialAttributeValues: [],
        },
        materialDemands: [],
        requestedQuantity: decimal(5),
        unit: 'kg',
        request: {
          status: 'SUBMITTED',
          ...scope,
          site: {
            status: 'ACTIVE',
            projectId: scope.projectId,
            project: { status: 'ACTIVE', companyId: scope.companyId },
            fulfillmentLocation: destination,
          },
        },
      }),
    },
    matchResult: {
      findFirst: vi.fn().mockResolvedValue({
        id: 'match',
        matchCandidates: [
          {
            inventoryStockId: 'stock',
            explanation: {
              materialMatch: 'EXACT',
              mandatoryTechnicalPassed: true,
              technicalRequirementsChecked: true,
            },
            eligibleQuantity: decimal(10),
          },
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
    reservation: { ...supplyWrites, aggregate: covered },
    projectAllocation: supplyWrites,
    supplierQuantityCommitment: {
      ...supplyWrites,
      findMany: vi.fn().mockResolvedValue([
        {
          id: 'commitment',
          remainingQuantity: decimal(2),
          procurementLines: [],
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
    service,
    prisma,
    covered,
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
  it('revalidates the stored deadline and transfer quantities before confirmation', async () => {
    const { service, run, findRun, findStock, quantityWrites } = fixture(decimal(1));
    vi.spyOn(service, 'read').mockResolvedValue({} as never);
    const [stock] = await findStock();
    stock.usableQuantity = decimal(12);
    const input = '2099-01-01T00:00:00Z';
    const option = {
      remainingQuantity: decimal(0),
      totalCost: decimal((await run()).plans[0].totalCost),
      sourceLines: [{ inventoryStockId: 'stock', quantity: decimal(5) }],
    };
    findRun.mockResolvedValue({
      currencyCode: 'SAR',
      matchResultId: 'match',
      parameters: { deadline: { input, utc: input } },
      optimizationOptions: [option],
    });
    const propose = () =>
      service.transferProposal('request-item', 'run', 'user', scope);
    await expect(propose()).resolves.toMatchObject({
      matchId: 'match',
      lines: [{ stockId: 'stock' }],
    });
    stock.usableQuantity = decimal(10);
    await expect(propose()).rejects.toMatchObject({ status: 409 });
    expect(quantityWrites).not.toHaveBeenCalled();
  });

  it('refuses cancelled requests without persisting a run', async () => {
    const { prisma, run, create } = fixture(decimal(1));
    const item = await prisma.materialRequestItem.findFirst();
    item.request.status = 'CANCELLED';
    await expect(run()).rejects.toMatchObject({ status: 400 });
    expect(create).not.toHaveBeenCalled();
  });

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
    expect(findRates).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        approvedAt: { lte: expect.any(Date) },
        approvedById: { not: null },
        revokedAt: null,
      }),
    }));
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
    const {
      run,
      read,
      create,
      findRun,
      findLocations,
      quantityWrites,
      assertPermission,
    } = fixture(decimal(1));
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
    findLocations.mockResolvedValue([
      {
        ...verified,
        id: 'origin',
        longitude: decimal(3),
        latitude: decimal(4),
        inventoryLocation: {
          companyId: scope.companyId,
          isActive: true,
          warehouse: {
            companyId: scope.companyId,
            projectId: scope.projectId,
            warehouseType: 'PROJECT',
          },
        },
      },
      {
        ...verified,
        id: 'dispatch',
        longitude: decimal(3),
        latitude: decimal(4),
        supplier: { companyId: scope.companyId },
      },
    ]);
    const saved = await read();
    expect(created.recommendedCategory).toBe('MIXED');
    expect(created.plans.length).toBeGreaterThan(1);
    expect(saved).toEqual(created);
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

  it.each(['revoked', 'changed', 'moved', 'legacy'])(
    'denies stored shipment geometry when its source cannot be reverified (%s)',
    async (state) => {
      const { read, findRun, findLocations } = fixture(decimal(1));
      const pin = {
        sourceId: 'stock',
        type: 'TRANSFER',
        status: 'ELIGIBLE',
        reasonCode: null,
        coordinates: [1, 2],
        locationId: 'origin',
        projectId: scope.projectId,
        siteId: null,
      };
      findRun.mockResolvedValue({
        parameters: {
          ...(state === 'legacy' ? {} : { mapCandidates: [pin] }),
          plans: [
            {
              shipments: [
                {
                  sourceId: 'stock',
                  kind: 'TRANSFER',
                  origin: [1, 2],
                  route: {
                    geometry: {
                      type: 'LineString',
                      coordinates: [
                        [1, 2],
                        [3, 4],
                      ],
                    },
                  },
                },
              ],
            },
          ],
        },
        optimizationOptions: [
          {
            sourceLines: [
              {
                sourceType: 'INVENTORY',
                inventoryStock: {
                  location: {
                    companyId: scope.companyId,
                    warehouse: {
                      companyId: scope.companyId,
                      projectId: scope.projectId,
                      warehouseType: 'PROJECT',
                    },
                  },
                },
              },
            ],
          },
        ],
      });
      findLocations.mockResolvedValue([
        {
          ...verified,
          id: 'origin',
          longitude: state === 'changed' ? decimal(9) : verified.longitude,
          revokedAt: state === 'revoked' ? new Date() : null,
          inventoryLocation: {
            companyId: scope.companyId,
            isActive: true,
            warehouse: {
              companyId: scope.companyId,
              projectId: state === 'moved' ? 'other-project' : scope.projectId,
              warehouseType: 'PROJECT',
            },
          },
        },
      ]);
      await expect(read()).rejects.toThrow(
        'Stored route access cannot be verified',
      );
    },
  );

  it('queries only live, approved, positive commitments for an active supplier and the requested material', async () => {
    const { run, findCommitments } = fixture(decimal(1));
    await run();
    expect(findCommitments).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          remainingQuantity: { gt: 0 },
          confirmedAt: { lte: expect.any(Date) },
          expiresAt: { gt: expect.any(Date) },
          revokedAt: null,
          quotation: expect.objectContaining({
            approvedAt: { lte: expect.any(Date) },
            approvedById: { not: null },
            validFrom: { lte: expect.any(Date) },
            validUntil: { gt: expect.any(Date) },
            revokedAt: null,
            unit: 'kg',
            offer: {
              isActive: true,
              materialId: 'material',
              supplier: { companyId: scope.companyId, status: 'ACTIVE' },
            },
          }),
        }),
      }),
    );
  });

  it('shares live stock math with Feature 4 while keeping assessment shortage separate from request demand', async () => {
    const { run, prisma, covered, findStock, create, quantityWrites } = fixture(
      decimal(1),
    );
    const [stock] = await findStock();
    stock.usableQuantity = new Prisma.Decimal('10.125');
    stock.projectAllocations = [{ quantity: new Prisma.Decimal('4.025') }];
    stock.reservations = [{ quantity: new Prisma.Decimal('3.050') }];
    covered.mockResolvedValue({
      _sum: { quantity: new Prisma.Decimal('1.950') },
    });
    const assessmentCreate = vi.fn(async ({ data }) => data);
    const projectedDemand = vi.fn().mockResolvedValue([
      {
        status: 'PARTIALLY_FULFILLED',
        requiredQuantity: new Prisma.Decimal('8.175'),
        fulfilledQuantity: new Prisma.Decimal('2.075'),
      },
    ]);
    const assessmentPrisma = Object.assign(prisma, {
      $transaction: (work: (db: unknown) => unknown) => work(prisma),
      materialDemand: { findMany: projectedDemand },
      inventoryLocation: {
        findFirst: vi.fn().mockResolvedValue({
          siteId: 'source-site',
          site: { projectId: scope.projectId },
        }),
      },
      surplusAssessment: {
        create: assessmentCreate,
        update: quantityWrites,
        delete: quantityWrites,
      },
    });
    const assessmentService = new SurplusShortageService(
      assessmentPrisma as unknown as PrismaService,
    );
    const assessment = await assessmentService.createAssessment({
      companyId: scope.companyId,
      materialId: 'material',
      locationId: 'source',
      assessmentDate: new Date('2030-01-01Z'),
      safetyStock: new Prisma.Decimal('0.025'),
      planningHorizonDays: 10,
    });
    expect(assessment.availableQuantity.toFixed(3)).toBe('3.050');
    expect(assessment.projectedDemand.toFixed(3)).toBe('6.100');
    expect(assessment.shortageQuantity.toFixed(3)).toBe('3.075');
    expect(projectedDemand).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          companyId: scope.companyId,
          projectId: scope.projectId,
          AND: [{ OR: [{ siteId: 'source-site' }, { siteId: null }] }],
          materialId: 'material',
        }),
      }),
    );
    const result = await run();
    expect(result.requiredQuantity).toBe('3.05');
    expect(result.plans[0]).toMatchObject({
      transferQuantity: '3.05',
      purchaseQuantity: '0',
      remaining: '0',
    });
    expect(covered).toHaveBeenCalledWith({
      where: {
        requestItemId: 'request-item',
        status: { in: ['ACTIVE', 'IN_TRANSIT', 'CONSUMED'] },
      },
      _sum: { quantity: true },
    });
    const queries = findStock.mock.calls.slice(1);
    expect(queries).toHaveLength(2);
    for (const [query] of queries) {
      const relations = query.select ?? query.include;
      expect(relations.reservations.where).toMatchObject({
        status: 'ACTIVE',
        projectAllocationId: null,
      });
      expect(query.where.location).toMatchObject({
        companyId: scope.companyId,
        isActive: true,
      });
    }
    projectedDemand.mockResolvedValue([
      {
        status: 'OPEN',
        requiredQuantity: new Prisma.Decimal('99.125'),
        fulfilledQuantity: decimal(0),
      },
    ]);
    const updatedAssessment = await assessmentService.createAssessment({
      companyId: scope.companyId,
      materialId: 'material',
      locationId: 'source',
      assessmentDate: new Date('2030-01-02Z'),
      safetyStock: new Prisma.Decimal('0.025'),
      planningHorizonDays: 10,
    });
    expect(updatedAssessment.shortageQuantity.toFixed(3)).toBe('96.100');
    expect((await run()).requiredQuantity).toBe('3.05');
    expect(create.mock.calls[0][0].data.parameters.requiredQuantity).toBe(
      '3.05',
    );
    expect(assessmentCreate).toHaveBeenCalledTimes(2);
    expect(projectedDemand).toHaveBeenCalledTimes(2);
    expect(quantityWrites).not.toHaveBeenCalled();
  });

  it('skips recommendations once request reservations already cover the item', async () => {
    const { run, covered, findStock, findCommitments, getRoute } = fixture(
      decimal(1),
    );
    covered.mockResolvedValue({ _sum: { quantity: decimal(6) } });
    const result = await run();
    expect(result).toMatchObject({
      outcome: 'NO_FULFILLMENT_REQUIRED',
      requiredQuantity: '0',
      plans: [],
    });
    expect(findStock).not.toHaveBeenCalled();
    expect(findCommitments).not.toHaveBeenCalled();
    expect(getRoute).not.toHaveBeenCalled();
  });

  it('never transfers stock exhausted by current holds even with a matching result', async () => {
    const { run, findStock } = fixture(decimal(1));
    const [stock] = await findStock();
    stock.reservations = [{ quantity: decimal(7) }];
    const result = await run();
    expect(result.mapCandidates).toContainEqual(
      expect.objectContaining({
        sourceId: 'stock',
        status: 'EXCLUDED',
        reasonCode: 'NO_TRANSFERABLE_QUANTITY',
      }),
    );
    expect(
      result.plans
        .flatMap((plan) => plan.shipments)
        .some((line) => line.kind === 'TRANSFER'),
    ).toBe(false);
  });

  it('does not introduce transfer stock without a current matching result', async () => {
    const { run, prisma } = fixture(decimal(1));
    prisma.matchResult.findFirst.mockResolvedValue(null);
    prisma.inventoryStock.findMany.mockResolvedValue([]);
    const result = await run();
    expect(result.warnings).toContainEqual({
      code: 'MATCHING_RESULT_UNAVAILABLE',
    });
    expect(prisma.matchResult.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          requestItemId: 'request-item',
          OR: [{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }],
        },
      }),
    );
    expect(prisma.inventoryStock.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { in: [] } }),
      }),
    );
    expect(
      result.plans
        .flatMap((plan) => plan.shipments)
        .every((line) => line.kind === 'PURCHASE'),
    ).toBe(true);
  });
});
