
import { Test, TestingModule } from '@nestjs/testing';
import {
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { InventoryStockService } from './inventory-stock.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthorizationService } from '../auth/authorization.service.js';

describe('InventoryStockService - Authorization', () => {
  let service: InventoryStockService;

  const userId = 'test-user';
  const companyId = 'company-1';
  const allowedProjectId = 'project-1';
  const deniedProjectId = 'project-2';

  const allowedLocationId = 'location-1';
  const deniedLocationId = 'location-2';
  const batchId = 'batch-1';

  const prisma = {
    companyMember: {
      findMany: vi.fn(),
    },
    inventoryLocation: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
    },
    inventoryStock: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
    },
    materialBatch: {
      findUnique: vi.fn(),
    },
  };

  const authorization = {
    assertPermission: vi.fn(),
  };

  const makeLocation = (
    locationId: string,
    projectId: string,
  ) => ({
    id: locationId,
    companyId,
    siteId: `site-${projectId}`,
    warehouseId: null,
    isActive: true,
    site: {
      id: `site-${projectId}`,
      projectId,
      project: {
        id: projectId,
        companyId,
      },
    },
    warehouse: null,
  });

  const makeMembership = () => ({
    companyId,
    roleAssignments: [
      {
        isActive: true,
        expiresAt: null,
        scopeType: 'PROJECT',
        projectId: allowedProjectId,
        siteId: null,
        role: {
          isActive: true,
          companyId,
          rolePermissions: [
            {
              permission: {
                code: 'inventory_stock.read',
                isActive: true,
              },
            },
          ],
        },
      },
    ],
  });

  beforeEach(async () => {
    vi.resetAllMocks();

    const module: TestingModule =
      await Test.createTestingModule({
        providers: [
          InventoryStockService,
          {
            provide: PrismaService,
            useValue: prisma,
          },
          {
            provide: AuthorizationService,
            useValue: authorization,
          },
        ],
      }).compile();

    service = module.get<InventoryStockService>(
      InventoryStockService,
    );

    prisma.inventoryLocation.findUnique.mockImplementation(
      async ({ where }: { where: { id: string } }) => {
        if (where.id === allowedLocationId) {
          return makeLocation(
            allowedLocationId,
            allowedProjectId,
          );
        }

        if (where.id === deniedLocationId) {
          return makeLocation(
            deniedLocationId,
            deniedProjectId,
          );
        }

        return null;
      },
    );

    authorization.assertPermission.mockImplementation(
      async (
        _userId: string,
        _permission: string,
        scope: { projectId?: string },
      ) => {
        if (scope.projectId !== allowedProjectId) {
          throw new ForbiddenException(
            'Insufficient permissions',
          );
        }
      },
    );

    prisma.companyMember.findMany.mockResolvedValue([
      makeMembership(),
    ]);

    prisma.inventoryLocation.findMany.mockResolvedValue([
      makeLocation(allowedLocationId, allowedProjectId),
      makeLocation(deniedLocationId, deniedProjectId),
    ]);

    prisma.inventoryStock.findMany.mockResolvedValue([]);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('rejects requests without an authenticated user', async () => {
    await expect(
      service.findAll(),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(
      prisma.inventoryStock.findMany,
    ).not.toHaveBeenCalled();
  });

  it('allows reading stock from an authorized project', async () => {
    const stock = {
      id: 'stock-1',
      locationId: allowedLocationId,
      batchId,
    };

    prisma.inventoryStock.findUnique.mockResolvedValue(
      stock,
    );

    const result = await service.findOne(
      stock.id,
      userId,
    );

    expect(result).toEqual(stock);

    expect(
      authorization.assertPermission,
    ).toHaveBeenCalledWith(
      userId,
      'inventory_stock.read',
      {
        companyId,
        projectId: allowedProjectId,
        siteId: `site-${allowedProjectId}`,
      },
    );
  });

  it('denies reading stock from another project', async () => {
    prisma.inventoryStock.findUnique.mockResolvedValue({
      id: 'stock-2',
      locationId: deniedLocationId,
      batchId,
    });

    await expect(
      service.findOne('stock-2', userId),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('denies creating stock in another project', async () => {
    await expect(
      service.create(
        {
          batchId,
          locationId: deniedLocationId,
        },
        userId,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(
      prisma.inventoryStock.create,
    ).not.toHaveBeenCalled();

    expect(
      prisma.materialBatch.findUnique,
    ).not.toHaveBeenCalled();
  });

  it('filters stock listings to authorized locations', async () => {
    await service.findAll(userId);

    expect(
      prisma.inventoryStock.findMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          locationId: {
            in: [allowedLocationId],
          },
        },
      }),
    );
  });

  it('denies listing stock at an unauthorized location', async () => {
    await expect(
      service.findAll(userId, deniedLocationId),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(
      prisma.inventoryStock.findMany,
    ).not.toHaveBeenCalled();
  });

  it('denies accessing another project stock summary', async () => {
    await expect(
      service.getSummary(userId, deniedLocationId),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(
      prisma.inventoryStock.findMany,
    ).not.toHaveBeenCalled();
  });

  it('returns no stock when user has no active membership', async () => {
    prisma.companyMember.findMany.mockResolvedValue([]);

    const result = await service.findAll(userId);

    expect(result).toEqual([]);

    expect(
      prisma.inventoryStock.findMany,
    ).not.toHaveBeenCalled();
  });
});
