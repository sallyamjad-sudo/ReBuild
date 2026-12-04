
import { describe, expect, it, vi } from 'vitest';

import { PrismaService } from '../prisma/prisma.service.js';
import { AuthorizationScopeService } from '../auth/scopes/authorization-scope.service.js';

describe('Inventory Location Scope Resolver', () => {
  const locationId = '550e8400-e29b-41d4-a716-446655440001';

  function createService(location: unknown) {
    const findUnique = vi.fn().mockResolvedValue(location);

    const prismaMock = {
      inventoryLocation: {
        findUnique,
      },
    } as unknown as PrismaService;

    return {
      service: new AuthorizationScopeService(prismaMock),
      findUnique,
    };
  }

  it('resolves a valid site location', async () => {
    const { service, findUnique } = createService({
      companyId: 'company-1',
      isActive: true,
      siteId: 'site-1',
      site: {
        projectId: 'project-1',
        project: {
          companyId: 'company-1',
        },
      },
      warehouse: null,
    });

    const result = await service.resolveInventoryLocation(
      locationId,
    );

    expect(result).toEqual({
      companyId: 'company-1',
      projectId: 'project-1',
      siteId: 'site-1',
    });

    expect(findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: locationId },
      }),
    );
  });

  it('resolves a valid project warehouse', async () => {
    const { service } = createService({
      companyId: 'company-1',
      isActive: true,
      siteId: null,
      site: null,
      warehouse: {
        isActive: true,
        companyId: 'company-1',
        projectId: 'project-2',
        project: {
          companyId: 'company-1',
        },
      },
    });

    const result = await service.resolveInventoryLocation(
      locationId,
    );

    expect(result).toEqual({
      companyId: 'company-1',
      projectId: 'project-2',
    });
  });

  it('rejects a site belonging to another company', async () => {
    const { service } = createService({
      companyId: 'company-1',
      isActive: true,
      siteId: 'site-1',
      site: {
        projectId: 'project-1',
        project: {
          companyId: 'company-2',
        },
      },
      warehouse: null,
    });

    await expect(
      service.resolveInventoryLocation(locationId),
    ).rejects.toThrow('Invalid inventory location scope');
  });

  it('rejects a warehouse belonging to another company', async () => {
    const { service } = createService({
      companyId: 'company-1',
      isActive: true,
      siteId: null,
      site: null,
      warehouse: {
        isActive: true,
        companyId: 'company-2',
        projectId: null,
        project: null,
      },
    });

    await expect(
      service.resolveInventoryLocation(locationId),
    ).rejects.toThrow('Invalid warehouse scope');
  });

  it('rejects an inactive inventory location', async () => {
    const { service } = createService({
      companyId: 'company-1',
      isActive: false,
      site: null,
      warehouse: null,
    });

    await expect(
      service.resolveInventoryLocation(locationId),
    ).rejects.toThrow(
      'Inventory location not found or inactive',
    );
  });

  it('rejects a missing inventory location', async () => {
    const { service } = createService(null);

    await expect(
      service.resolveInventoryLocation(locationId),
    ).rejects.toThrow(
      'Inventory location not found or inactive',
    );
  });
});
