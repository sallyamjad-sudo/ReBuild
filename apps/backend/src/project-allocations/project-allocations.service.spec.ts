
import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthorizationService } from '../auth/authorization.service.js';
import { ProjectAllocationsService } from './project-allocations.service.js';

describe('ProjectAllocationsService security', () => {
  let service: ProjectAllocationsService;

  const userId = '11111111-1111-4111-8111-111111111111';
  const companyId = '22222222-2222-4222-8222-222222222222';
  const projectId = '33333333-3333-4333-8333-333333333333';
  const otherProjectId = '44444444-4444-4444-8444-444444444444';
  const siteId = '55555555-5555-4555-8555-555555555555';
  const stockId = '66666666-6666-4666-8666-666666666666';
  const allocationId = '77777777-7777-4777-8777-777777777777';

  const project = {
    status: 'ACTIVE',
    id: projectId,
    companyId,
  };

  const location = {
    id: '88888888-8888-4888-8888-888888888888',
    companyId,
    siteId,
    warehouseId: null,
    isActive: true,
    site: {
      projectId,
      project: {
        companyId,
      },
    },
    warehouse: null,
  };

  const stock = {
    id: stockId,
    usableQuantity: new Prisma.Decimal(100),
    location,
  };

  const allocation = {
    id: allocationId,
    projectId,
    inventoryStockId: stockId,
    quantity: new Prisma.Decimal(30),
    project,
    inventoryStock: stock,
  };

  const prismaMock = {
    $transaction: vi.fn(),
    project: {
      findUnique: vi.fn(),
    },
    inventoryStock: {
      findUnique: vi.fn(),
    },
    projectAllocation: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      aggregate: vi.fn(),
    },
    reservation: {
      aggregate: vi.fn(),
      count: vi.fn(),
    },
  };

  const authorizationMock = {
    assertPermission: vi.fn(),
  };

  beforeEach(async () => {
    vi.resetAllMocks();

    prismaMock.$transaction.mockImplementation(
      async (callback: (tx: any) => Promise<unknown>) =>
        callback(prismaMock),
    );

    authorizationMock.assertPermission.mockResolvedValue(
      undefined,
    );

    prismaMock.project.findUnique.mockResolvedValue(project);
    prismaMock.inventoryStock.findUnique.mockResolvedValue(
      stock,
    );

    prismaMock.projectAllocation.findUnique.mockResolvedValue(
      allocation,
    );
    prismaMock.projectAllocation.findMany.mockResolvedValue([
      allocation,
    ]);

    prismaMock.projectAllocation.aggregate.mockResolvedValue({
      _sum: {
        quantity: new Prisma.Decimal(0),
      },
    });

    prismaMock.reservation.aggregate.mockResolvedValue({
      _sum: {
        quantity: new Prisma.Decimal(0),
      },
    });

    prismaMock.reservation.count.mockResolvedValue(0);

    prismaMock.projectAllocation.create.mockResolvedValue(
      allocation,
    );
    prismaMock.projectAllocation.update.mockResolvedValue(
      allocation,
    );
    prismaMock.projectAllocation.delete.mockResolvedValue(
      allocation,
    );

    const module: TestingModule =
      await Test.createTestingModule({
        providers: [
          ProjectAllocationsService,
          {
            provide: PrismaService,
            useValue: prismaMock,
          },
          {
            provide: AuthorizationService,
            useValue: authorizationMock,
          },
        ],
      }).compile();

    service = module.get<ProjectAllocationsService>(
      ProjectAllocationsService,
    );
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('rejects reading without authentication', async () => {
    await expect(
      service.findOne(allocationId),
    ).rejects.toThrow(UnauthorizedException);

    expect(
      prismaMock.projectAllocation.findUnique,
    ).not.toHaveBeenCalled();
  });

  it('allows reading when project and stock scopes are authorized', async () => {
    const result = await service.findOne(
      allocationId,
      userId,
    );

    expect(result.id).toBe(allocationId);

    expect(
      authorizationMock.assertPermission,
    ).toHaveBeenCalledTimes(2);

    expect(
      authorizationMock.assertPermission,
    ).toHaveBeenNthCalledWith(
      1,
      userId,
      'project_allocation.read',
      {
        companyId,
        projectId,
      },
    );

    expect(
      authorizationMock.assertPermission,
    ).toHaveBeenNthCalledWith(
      2,
      userId,
      'project_allocation.read',
      {
        companyId,
        projectId,
        siteId,
      },
    );

    // Internal location relation is not exposed
    // in the returned inventory stock object.
    expect(result.inventoryStock).not.toHaveProperty(
      'location',
    );
  });

  it('rejects reading when project permission is denied', async () => {
    authorizationMock.assertPermission.mockRejectedValueOnce(
      new ForbiddenException('Project access denied'),
    );

    await expect(
      service.findOne(allocationId, userId),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects reading when stock location permission is denied', async () => {
    authorizationMock.assertPermission
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(
        new ForbiddenException('Stock access denied'),
      );

    await expect(
      service.findOne(allocationId, userId),
    ).rejects.toThrow(ForbiddenException);

    expect(
      authorizationMock.assertPermission,
    ).toHaveBeenCalledTimes(2);
  });

  it('filters unauthorized allocations from the list', async () => {
    const otherAllocation = {
      ...allocation,
      id: otherProjectId,
      projectId: otherProjectId,
      project: {
        id: otherProjectId,
        companyId,
      },
    };

    prismaMock.projectAllocation.findMany.mockResolvedValue([
      allocation,
      otherAllocation,
    ]);

    authorizationMock.assertPermission.mockImplementation(
      async (
        _userId: string,
        _permissionCode: string,
        scope: { projectId?: string },
      ) => {
        if (scope.projectId === otherProjectId) {
          throw new ForbiddenException(
            'Outside authorized project',
          );
        }
      },
    );

    const result = await service.findAll(
      undefined,
      undefined,
      userId,
    );

    expect(result).toHaveLength(1);
    expect(result[0].id).toBe(allocationId);
  });

  it('rejects creating without authentication', async () => {
    await expect(
      service.create({
        inventoryStockId: stockId,
        projectId,
        quantity: 10,
      }),
    ).rejects.toThrow(UnauthorizedException);

    expect(
      prismaMock.projectAllocation.create,
    ).not.toHaveBeenCalled();
  });

  it('rejects creating when stock permission is denied', async () => {
    authorizationMock.assertPermission
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(
        new ForbiddenException('Stock access denied'),
      );

    await expect(
      service.create(
        {
          inventoryStockId: stockId,
          projectId,
          quantity: 10,
        },
        userId,
      ),
    ).rejects.toThrow(ForbiddenException);

    expect(
      prismaMock.projectAllocation.create,
    ).not.toHaveBeenCalled();
  });

  it('rejects allocations across different companies', async () => {
    prismaMock.project.findUnique.mockResolvedValue({
      ...project,
      companyId: otherProjectId,
    });

    await expect(
      service.create(
        {
          inventoryStockId: stockId,
          projectId,
          quantity: 10,
        },
        userId,
      ),
    ).rejects.toThrow(BadRequestException);

    expect(
      prismaMock.projectAllocation.create,
    ).not.toHaveBeenCalled();
  });

  it('rejects updating without permission before changing quantities', async () => {
    authorizationMock.assertPermission.mockRejectedValueOnce(
      new ForbiddenException('Update denied'),
    );

    await expect(
      service.update(
        allocationId,
        { quantity: 40 },
        userId,
      ),
    ).rejects.toThrow(ForbiddenException);

    expect(
      prismaMock.projectAllocation.update,
    ).not.toHaveBeenCalled();
  });

  it('rejects deletion without permission', async () => {
    authorizationMock.assertPermission.mockRejectedValueOnce(
      new ForbiddenException('Delete denied'),
    );

    await expect(
      service.remove(allocationId, userId),
    ).rejects.toThrow(ForbiddenException);

    expect(
      prismaMock.projectAllocation.delete,
    ).not.toHaveBeenCalled();

    expect(
      prismaMock.reservation.count,
    ).not.toHaveBeenCalled();
  });
  it('keeps a released allocation record and clears only its available quantity', async () => {
    await service.remove(allocationId, userId);
    expect(prismaMock.reservation.count).toHaveBeenCalledWith({
      where: { projectAllocationId: allocationId, status: 'ACTIVE' },
    });
    expect(prismaMock.projectAllocation.update).toHaveBeenCalledWith({
      where: { id: allocationId }, data: { quantity: new Prisma.Decimal(0) },
    });
    expect(prismaMock.projectAllocation.delete).not.toHaveBeenCalled();
  });
});
