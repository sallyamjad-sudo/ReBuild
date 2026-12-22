import { ProjectClosureService } from '../projects/project-closure.service.js';

import {
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { InventoryLocationsService } from './inventory-locations.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthorizationService } from '../auth/authorization.service.js';

describe('InventoryLocationsService - Authorization', () => {
  let service: InventoryLocationsService;

  const userId = 'user-1';
  const companyId = 'company-1';
  const otherCompanyId = 'company-2';
  const projectId = 'project-1';
  const siteId = 'site-1';
  const warehouseId = 'warehouse-1';
  const locationId = 'location-1';
  const otherLocationId = 'location-2';

  const makeSiteLocation = (
    id = locationId,
    ownerCompanyId = companyId,
  ) => ({
    id,
    companyId: ownerCompanyId,
    siteId,
    warehouseId: null,
    isActive: true,
    site: {
      id: siteId,
      status: 'ACTIVE',
      projectId,
      project: {
        id: projectId,
        companyId: ownerCompanyId,
      },
    },
    warehouse: null,
  });

  const makeWarehouseLocation = () => ({
    id: 'warehouse-location-1',
    companyId,
    siteId: null,
    warehouseId,
    isActive: true,
    site: null,
    warehouse: {
      id: warehouseId,
      companyId, warehouseType: 'CENTRAL', projectId: null, project: null, isActive: true,
    },
  });

  const prisma = {
    $transaction: vi.fn(),
    project: { findMany: vi.fn() },
    company: {
      findUnique: vi.fn(),
    },
    site: {
      findUnique: vi.fn(),
    },
    warehouse: {
      findUnique: vi.fn(),
    },
    inventoryLocation: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
  };

  const authorization = {
    assertPermission: vi.fn(),
    grants: vi.fn(),
  };

  beforeEach(async () => {
    vi.resetAllMocks();
    prisma.$transaction.mockImplementation(async (work: (db: typeof prisma) => unknown) => work(prisma));
    prisma.project.findMany.mockResolvedValue([{ status: 'ACTIVE' }]);

    const module: TestingModule =
      await Test.createTestingModule({
        providers: [
          InventoryLocationsService,
          { provide: ProjectClosureService, useValue: { assertLocationCanDeactivate: vi.fn() } },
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

    service = module.get<InventoryLocationsService>(
      InventoryLocationsService,
    );

    prisma.company.findUnique.mockResolvedValue({
      id: companyId,
    });

    prisma.site.findUnique.mockResolvedValue({
      status: 'ACTIVE',
      id: siteId,
      projectId,
      project: {
        id: projectId,
        companyId,
      },
    });

    prisma.warehouse.findUnique.mockResolvedValue({
      isActive: true,
      id: warehouseId,
      companyId, warehouseType: 'CENTRAL', projectId: null,
    });

    prisma.inventoryLocation.findUnique.mockResolvedValue(
      makeSiteLocation(),
    );

    authorization.grants.mockResolvedValue([{ companyId }]);

    prisma.inventoryLocation.findMany.mockResolvedValue([
      makeSiteLocation(),
    ]);

    authorization.assertPermission.mockImplementation(
      async (
        _userId: string,
        _permission: string,
        scope: { companyId: string },
      ) => {
        if (scope.companyId !== companyId) {
          throw new ForbiddenException(
            'Insufficient permissions',
          );
        }
      },
    );
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('rejects unauthenticated users', async () => {
    await expect(
      service.findOne(locationId),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(
      prisma.inventoryLocation.findUnique,
    ).not.toHaveBeenCalled();
  });

  it('allows reading a location in the authorized company', async () => {
    const result = await service.findOne(
      locationId,
      userId,
    );

    expect(result).toMatchObject({ id: locationId, companyId, site: { id: siteId, projectId } });
    expect(result.site).not.toHaveProperty('project');

    expect(
      authorization.assertPermission,
    ).toHaveBeenCalledWith(
      userId,
      'inventory_location.read',
      {
        companyId,
        projectId,
        siteId,
      },
    );
  });

  it('denies reading a location in another company', async () => {
    prisma.inventoryLocation.findUnique.mockResolvedValue(
      makeSiteLocation(otherLocationId, otherCompanyId),
    );

    await expect(
      service.findOne(otherLocationId, userId),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('denies creating a location without permission', async () => {
    authorization.assertPermission.mockRejectedValue(
      new ForbiddenException(
        'Insufficient permissions',
      ),
    );

    await expect(
      service.create(
        { companyId, siteId },
        userId,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(
      prisma.inventoryLocation.create,
    ).not.toHaveBeenCalled();
  });

  it('uses verified project scope when creating a site location', async () => {
    const created = {
      id: 'new-location',
      companyId,
      siteId,
    };

    prisma.inventoryLocation.create.mockResolvedValue(
      created,
    );

    const result = await service.create(
      { companyId, siteId },
      userId,
    );

    expect(result).toEqual(created);

    expect(
      authorization.assertPermission,
    ).toHaveBeenCalledWith(
      userId,
      'inventory_location.create',
      {
        companyId,
        projectId,
        siteId,
      },
      prisma,
    );
  });

  it('uses company scope when creating a warehouse location', async () => {
    prisma.inventoryLocation.create.mockResolvedValue({
      id: 'new-warehouse-location',
      companyId,
      warehouseId,
    });

    await service.create(
      { companyId, warehouseId },
      userId,
    );

    expect(
      authorization.assertPermission,
    ).toHaveBeenCalledWith(
      userId,
      'inventory_location.create',
      {
        companyId,
      },
      prisma,
    );
  });

  it('filters locations outside the authorized company', async () => {
    const result = await service.findAll(
      undefined,
      userId,
    );

    expect(result).toEqual([makeSiteLocation()]);

    expect(
      prisma.inventoryLocation.findMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { OR: expect.arrayContaining([{ companyId, warehouseId: null, site: { id: undefined, project: { id: undefined, companyId } } }]) },
      }),
    );
  });

  it('returns no locations without active company membership', async () => {
    authorization.grants.mockResolvedValue([]);

    const result = await service.findAll(
      undefined,
      userId,
    );

    expect(result).toEqual([]);

    expect(
      prisma.inventoryLocation.findMany,
    ).not.toHaveBeenCalled();
  });

  it('denies updating a location without permission', async () => {
    authorization.assertPermission.mockRejectedValue(
      new ForbiddenException(
        'Insufficient permissions',
      ),
    );

    await expect(
      service.update(
        locationId,
        { isActive: false },
        userId,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(
      prisma.inventoryLocation.update,
    ).not.toHaveBeenCalled();
  });

  it('allows updating an authorized location', async () => {
    prisma.inventoryLocation.update.mockResolvedValue({
      ...makeSiteLocation(),
      isActive: false,
    });

    const result = await service.update(
      locationId,
      { isActive: false },
      userId,
    );

    expect(result.isActive).toBe(false);

    expect(
      authorization.assertPermission,
    ).toHaveBeenCalledWith(
      userId,
      'inventory_location.update',
      {
        companyId,
        projectId,
        siteId,
      },
      prisma,
    );
  });

  it('denies deleting a location without permission', async () => {
    authorization.assertPermission.mockRejectedValue(
      new ForbiddenException(
        'Insufficient permissions',
      ),
    );

    await expect(
      service.remove(locationId, userId),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(
      prisma.inventoryLocation.delete,
    ).not.toHaveBeenCalled();
  });

  it('deactivates a location through the legacy delete route and preserves the record', async () => {
    prisma.inventoryLocation.update.mockResolvedValue({ ...makeSiteLocation(), isActive: false });
    const result = await service.remove(locationId, userId);
    expect(result.isActive).toBe(false);
    expect(authorization.assertPermission).toHaveBeenCalledWith(userId, 'inventory_location.delete', { companyId, projectId, siteId }, prisma);
    expect(prisma.inventoryLocation.update).toHaveBeenCalledWith({ where: { id: locationId }, data: { isActive: false } });
    expect(prisma.inventoryLocation.delete).not.toHaveBeenCalled();
  });

  it('rejects reactivation under an inactive site', async () => {
    const location = makeSiteLocation();
    prisma.inventoryLocation.findUnique.mockResolvedValue({ ...location, isActive: false, site: { ...location.site, status: 'INACTIVE' } });
    await expect(service.update(locationId, { isActive: true }, userId)).rejects.toThrow('inactive');
    expect(prisma.inventoryLocation.update).not.toHaveBeenCalled();
  });

  it('rejects an invalid company relationship', async () => {
    prisma.inventoryLocation.findUnique.mockResolvedValue({
      ...makeSiteLocation(),
      site: {
        id: siteId,
        projectId,
        project: {
          id: projectId,
          companyId: otherCompanyId,
        },
      },
    });

    await expect(
      service.findOne(locationId, userId),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(
      authorization.assertPermission,
    ).not.toHaveBeenCalled();
  });

  it('checks warehouse locations at company scope', async () => {
    prisma.inventoryLocation.findUnique.mockResolvedValue(
      makeWarehouseLocation(),
    );

    await service.findOne(
      'warehouse-location-1',
      userId,
    );

    expect(
      authorization.assertPermission,
    ).toHaveBeenCalledWith(
      userId,
      'inventory_location.read',
      { companyId },
    );
  });
});
