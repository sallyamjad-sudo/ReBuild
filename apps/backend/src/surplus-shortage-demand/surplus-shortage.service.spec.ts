import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '../generated/prisma/client.js';

import { SurplusShortageService } from './surplus-shortage.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

const decimal = (value: number | string) => new Prisma.Decimal(value);

describe('SurplusShortageService', () => {
  it('calculates projected demand from open and partial demands', async () => {
    const findMany = vi.fn().mockResolvedValue([
      {
        requiredQuantity: decimal(100),
        fulfilledQuantity: decimal(20),
        status: 'PARTIALLY_FULFILLED',
      },
      {
        requiredQuantity: decimal(50),
        fulfilledQuantity: decimal(0),
        status: 'OPEN',
      },
    ]);

    const prismaMock = {
      materialDemand: { findMany },
    } as unknown as PrismaService;

    const service = new SurplusShortageService(prismaMock);

    const result = await service.getProjectedDemand(
      'company-1',
      'material-1',
      'project-1',
    );

    expect(result.toString()).toBe('130');

    expect(findMany).toHaveBeenCalledWith({
      where: {
        companyId: 'company-1',
        materialId: 'material-1',
        projectId: 'project-1',
        status: {
          in: ['OPEN', 'PARTIALLY_FULFILLED'],
        },
      },
      select: {
        requiredQuantity: true,
        fulfilledQuantity: true,
        status: true,
      },
    });
  });

  it('returns zero when there are no active demands', async () => {
    const prismaMock = {
      materialDemand: {
        findMany: vi.fn().mockResolvedValue([]),
      },
    } as unknown as PrismaService;

    const service = new SurplusShortageService(prismaMock);

    const result = await service.getProjectedDemand(
      'company-1',
      'material-1',
      'project-1',
    );

    expect(result.toString()).toBe('0');
  });

  it('calculates surplus and shortage using the calculator', () => {
    const service = new SurplusShortageService({} as PrismaService);

    const result = service.calculateAssessment(
      decimal(40),
      decimal(60),
      decimal(10),
    );

    expect(result.surplusQuantity.toString()).toBe('0');
    expect(result.shortageQuantity.toString()).toBe('30');
  });


  it('calculates available quantity after active reservations', async () => {
    const findMany = vi.fn().mockResolvedValue([
      {
        usableQuantity: decimal(100),
        projectAllocations: [],
        reservations: [
          { quantity: decimal(20) },
          { quantity: decimal(10) },
        ],
      },
    ]);

    const prismaMock = {
      inventoryStock: { findMany },
    } as unknown as PrismaService;

    const service = new SurplusShortageService(prismaMock);

    const result = await service.getAvailableQuantity(
      'company-1',
      'material-1',
      'location-1',
    );

    expect(result.toString()).toBe('70');

    expect(findMany).toHaveBeenCalledWith({
      where: {
        locationId: 'location-1',
        location: {
          companyId: 'company-1',
          isActive: true,
        },
        batch: expect.objectContaining({ materialId: 'material-1', isActive: true, AND: expect.any(Array) }),
      },
      select: {
        usableQuantity: true,
        projectAllocations: {
          select: { quantity: true },
        },
        reservations: {
          where: {
            status: 'ACTIVE',
            projectAllocationId: null,
          },
          select: { quantity: true },
        },
      },
    });
  });

  it('sums available quantities across multiple stock batches', async () => {
    const prismaMock = {
      inventoryStock: {
        findMany: vi.fn().mockResolvedValue([
          {
            usableQuantity: decimal(100),
            projectAllocations: [],
            reservations: [{ quantity: decimal(20) }],
          },
          {
            usableQuantity: decimal(50),
            projectAllocations: [],
            reservations: [{ quantity: decimal(10) }],
          },
        ]),
      },
    } as unknown as PrismaService;

    const service = new SurplusShortageService(prismaMock);

    const result = await service.getAvailableQuantity(
      'company-1',
      'material-1',
      'location-1',
    );

    expect(result.toString()).toBe('120');
  });

  it('returns zero when no matching stock exists', async () => {
    const prismaMock = {
      inventoryStock: {
        findMany: vi.fn().mockResolvedValue([]),
      },
    } as unknown as PrismaService;

    const service = new SurplusShortageService(prismaMock);

    const result = await service.getAvailableQuantity(
      'company-1',
      'material-1',
      'location-1',
    );

    expect(result.toString()).toBe('0');
  });

  it('never returns negative availability', async () => {
    const prismaMock = {
      inventoryStock: {
        findMany: vi.fn().mockResolvedValue([
          {
            usableQuantity: decimal(10),
            projectAllocations: [],
            reservations: [{ quantity: decimal(20) }],
          },
        ]),
      },
    } as unknown as PrismaService;

    const service = new SurplusShortageService(prismaMock);

    const result = await service.getAvailableQuantity(
      'company-1',
      'material-1',
      'location-1',
    );

    expect(result.toString()).toBe('0');
  });

  it('preserves decimal precision in available quantity', async () => {
    const prismaMock = {
      inventoryStock: {
        findMany: vi.fn().mockResolvedValue([
          {
            usableQuantity: decimal('15.750'),
            projectAllocations: [],
            reservations: [{ quantity: decimal('2.125') }],
          },
        ]),
      },
    } as unknown as PrismaService;

    const service = new SurplusShortageService(prismaMock);

    const result = await service.getAvailableQuantity(
      'company-1',
      'material-1',
      'location-1',
    );

    expect(result.toString()).toBe('13.625');
  });


  it('filters demand by planning horizon', async () => {
    const findMany = vi.fn().mockResolvedValue([
      {
        requiredQuantity: decimal(100),
        fulfilledQuantity: decimal(20),
        status: 'PARTIALLY_FULFILLED',
      },
    ]);

    const prismaMock = {
      materialDemand: { findMany },
    } as unknown as PrismaService;

    const service = new SurplusShortageService(prismaMock);
    const assessmentDate = new Date('2026-12-03T00:00:00.000Z');

    const result = await service.getProjectedDemand(
      'company-1',
      'material-1',
      'project-1',
      14,
      assessmentDate,
    );

    expect(result.toString()).toBe('80');

    expect(findMany).toHaveBeenCalledWith({
      where: {
        companyId: 'company-1',
        materialId: 'material-1',
        projectId: 'project-1',
        status: {
          in: ['OPEN', 'PARTIALLY_FULFILLED'],
        },
        OR: [
          {
            requiredByDate: {
              lte: new Date('2026-12-17T00:00:00.000Z'),
            },
          },
          { requiredByDate: null },
        ],
      },
      select: {
        requiredQuantity: true,
        fulfilledQuantity: true,
        status: true,
      },
    });
  });

  it('refuses site surplus while in-horizon demand is unassigned', async () => {
    const service = new SurplusShortageService({ materialDemand: { findMany: async () => [
      { siteId: null, requiredQuantity: decimal(5), fulfilledQuantity: decimal(1), status: 'OPEN' }
    ] } } as unknown as PrismaService);
    await expect(service.getProjectedDemand('c','m','p',10,new Date(),'site')).rejects.toMatchObject({status:409});
  });

  it('rejects a negative planning horizon', async () => {
    const service = new SurplusShortageService({} as PrismaService);

    await expect(
      service.getProjectedDemand(
        'company-1',
        'material-1',
        'project-1',
        -1,
      ),
    ).rejects.toThrow('Invalid planning horizon');
  });

  it('rejects an invalid assessment date', async () => {
    const service = new SurplusShortageService({} as PrismaService);

    await expect(
      service.getProjectedDemand(
        'company-1',
        'material-1',
        'project-1',
        14,
        new Date('invalid'),
      ),
    ).rejects.toThrow('Invalid assessment date');
  });


  it('creates and saves a surplus assessment', async () => {
    const create = vi.fn().mockImplementation(async ({ data }) => ({
      id: 'assessment-1',
      ...data,
    }));

    const prismaMock = {
      inventoryLocation: {
        findFirst: vi.fn().mockResolvedValue({
          siteId: 'site-1',
          site: { projectId: 'project-1' },
          warehouse: null,
        }),
      },
      materialDemand: {
        findMany: vi.fn().mockResolvedValue([
          {
            requiredQuantity: decimal(70),
            fulfilledQuantity: decimal(0),
            status: 'OPEN',
          },
        ]),
      },
      inventoryStock: {
        findMany: vi.fn().mockResolvedValue([
          {
            usableQuantity: decimal(100),
            projectAllocations: [],
            reservations: [],
          },
        ]),
      },
      $transaction(work: (db: unknown) => unknown) {return work(this);},
      surplusAssessment: { create },
    } as unknown as PrismaService;

    const service = new SurplusShortageService(prismaMock);
    const assessmentDate = new Date('2026-12-03T00:00:00.000Z');

    const result = await service.createAssessment({
      companyId: 'company-1',
      materialId: 'material-1',
      locationId: 'location-1',
      safetyStock: decimal(10),
      planningHorizonDays: 14,
      assessmentDate,
    });

    expect(result.id).toBe('assessment-1');

    expect(create).toHaveBeenCalledOnce();

    const saved = create.mock.calls[0][0].data;

    expect(saved.companyId).toBe('company-1');
    expect(saved.materialId).toBe('material-1');
    expect(saved.locationId).toBe('location-1');
    expect(saved.availableQuantity.toString()).toBe('100');
    expect(saved.projectedDemand.toString()).toBe('70');
    expect(saved.safetyStock.toString()).toBe('10');
    expect(saved.surplusQuantity.toString()).toBe('20');
    expect(saved.shortageQuantity.toString()).toBe('0');
    expect(saved.planningHorizonDays).toBe(14);
    expect(saved.assessmentDate).toEqual(assessmentDate);
  });

  it('does not save an assessment with negative safety stock', async () => {
    const create = vi.fn();

    const prismaMock = {
      $transaction(work: (db: unknown) => unknown) {return work(this);},
      surplusAssessment: { create },
    } as unknown as PrismaService;

    const service = new SurplusShortageService(prismaMock);

    await expect(
      service.createAssessment({
        companyId: 'company-1',
        materialId: 'material-1',
        locationId: 'location-1',
        safetyStock: decimal(-5),
        planningHorizonDays: 14,
        assessmentDate: new Date('2026-12-03'),
      }),
    ).rejects.toThrow('Safety stock cannot be negative');

    expect(create).not.toHaveBeenCalled();
  });

  it('does not save an assessment for a central warehouse', async () => {
    const create = vi.fn();

    const prismaMock = {
      inventoryLocation: {
        findFirst: vi.fn().mockResolvedValue({
          siteId: null,
          site: null,
          warehouse: {
            projectId: null,
            isActive: true,
          },
        }),
      },
      $transaction(work: (db: unknown) => unknown) {return work(this);},
      surplusAssessment: { create },
    } as unknown as PrismaService;

    const service = new SurplusShortageService(prismaMock);

    await expect(
      service.createAssessment({
        companyId: 'company-1',
        materialId: 'material-1',
        locationId: 'location-1',
        safetyStock: decimal(10),
        planningHorizonDays: 14,
        assessmentDate: new Date('2026-12-03'),
      }),
    ).rejects.toThrow(
      'Central warehouse requires a separate demand policy',
    );

    expect(create).not.toHaveBeenCalled();
  });

  it('does not save an assessment with an invalid planning horizon', async () => {
    const create = vi.fn();

    const prismaMock = {
      $transaction(work: (db: unknown) => unknown) {return work(this);},
      surplusAssessment: { create },
    } as unknown as PrismaService;

    const service = new SurplusShortageService(prismaMock);

    await expect(
      service.createAssessment({
        companyId: 'company-1',
        materialId: 'material-1',
        locationId: 'location-1',
        safetyStock: decimal(10),
        planningHorizonDays: -1,
        assessmentDate: new Date('2026-12-03'),
      }),
    ).rejects.toThrow('Invalid planning horizon');

    expect(create).not.toHaveBeenCalled();
  });


  it('resolves a site inventory location', async () => {
    const prismaMock = {
      inventoryLocation: {
        findFirst: vi.fn().mockResolvedValue({
          siteId: 'site-1',
          site: { projectId: 'project-1' },
          warehouse: null,
        }),
      },
    } as unknown as PrismaService;

    const service = new SurplusShortageService(prismaMock);

    const result = await service.resolveLocationScope(
      'company-1',
      'location-1',
    );

    expect(result).toEqual({
      projectId: 'project-1',
      siteId: 'site-1',
    });
  });

  it('resolves a project warehouse location', async () => {
    const prismaMock = {
      inventoryLocation: {
        findFirst: vi.fn().mockResolvedValue({
          siteId: null,
          site: null,
          warehouse: {
            projectId: 'project-2',
            isActive: true,
          },
        }),
      },
    } as unknown as PrismaService;

    const service = new SurplusShortageService(prismaMock);

    const result = await service.resolveLocationScope(
      'company-1',
      'location-2',
    );

    expect(result).toEqual({
      projectId: 'project-2',
    });
  });

  it('rejects a central warehouse without a demand policy', async () => {
    const prismaMock = {
      inventoryLocation: {
        findFirst: vi.fn().mockResolvedValue({
          siteId: null,
          site: null,
          warehouse: {
            projectId: null,
            isActive: true,
          },
        }),
      },
    } as unknown as PrismaService;

    const service = new SurplusShortageService(prismaMock);

    await expect(
      service.resolveLocationScope('company-1', 'location-3'),
    ).rejects.toThrow(
      'Central warehouse requires a separate demand policy',
    );
  });

  it('rejects an inactive warehouse', async () => {
    const prismaMock = {
      inventoryLocation: {
        findFirst: vi.fn().mockResolvedValue({
          siteId: null,
          site: null,
          warehouse: {
            projectId: 'project-1',
            isActive: false,
          },
        }),
      },
    } as unknown as PrismaService;

    const service = new SurplusShortageService(prismaMock);

    await expect(
      service.resolveLocationScope('company-1', 'location-4'),
    ).rejects.toThrow('Warehouse is inactive');
  });

  it('rejects a missing or inactive inventory location', async () => {
    const prismaMock = {
      inventoryLocation: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
    } as unknown as PrismaService;

    const service = new SurplusShortageService(prismaMock);

    await expect(
      service.resolveLocationScope('company-1', 'location-5'),
    ).rejects.toThrow(
      'Inventory location not found or inactive',
    );
  });

  it('excludes allocated stock without double-counting reservations', async () => {
    const findMany = vi.fn().mockResolvedValue([
      {
        usableQuantity: decimal(100),
        projectAllocations: [{ quantity: decimal(30) }],
        reservations: [{ quantity: decimal(10) }],
      },
    ]);

    const prismaMock = {
      inventoryStock: { findMany },
    } as unknown as PrismaService;

    const service = new SurplusShortageService(prismaMock);
    const result = await service.getAvailableQuantity(
      'company-1',
      'material-1',
      'location-1',
    );

    expect(result.toString()).toBe('60');
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          projectAllocations: { select: { quantity: true } },
          reservations: {
            where: {
              status: 'ACTIVE',
              projectAllocationId: null,
            },
            select: { quantity: true },
          },
        }),
      }),
    );
  });

});
