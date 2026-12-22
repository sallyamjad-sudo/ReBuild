import { ForbiddenException } from '@nestjs/common';
import type { PermissionScope } from '../auth/authorization.service.js';
import type { Prisma } from '../generated/prisma/client.js';

type ScopeLocation = {
  companyId: string;
  siteId: string | null;
  warehouseId: string | null;
  site: { projectId: string; project: { companyId: string } } | null;
  warehouse: {
    companyId: string;
    warehouseType: 'CENTRAL' | 'PROJECT';
    projectId: string | null;
    project: { companyId: string } | null;
  } | null;
};

export const locationScopeRelations = {
  site: { include: { project: { select: { id: true, companyId: true } } } },
  warehouse: {
    include: { project: { select: { id: true, companyId: true } } },
  },
} satisfies Prisma.InventoryLocationInclude;

export function inventoryLocationScope(
  location: ScopeLocation,
): PermissionScope {
  const { companyId, site, siteId, warehouse, warehouseId } = location;
  if (siteId && !warehouseId && site?.project.companyId === companyId) {
    return { companyId, projectId: site.projectId, siteId };
  }
  if (warehouseId && !siteId && warehouse?.companyId === companyId) {
    if (warehouse.warehouseType === 'CENTRAL' && warehouse.projectId === null)
      return { companyId };
    if (
      warehouse.warehouseType === 'PROJECT' &&
      warehouse.projectId &&
      warehouse.project?.companyId === companyId
    ) {
      return { companyId, projectId: warehouse.projectId };
    }
  }
  throw new ForbiddenException('Invalid inventory location scope');
}

export function stockLocationFilters(
  grants: readonly PermissionScope[],
): Prisma.InventoryLocationWhereInput[] {
  return grants.flatMap(({ companyId, projectId, siteId }) => [
    {
      companyId,
      warehouseId: null,
      site: { id: siteId, project: { id: projectId, companyId } },
    },
    ...(!siteId
      ? [
          {
            companyId,
            siteId: null,
            warehouse: {
              companyId,
              warehouseType: 'PROJECT' as const,
              project: { id: projectId, companyId },
            },
          },
        ]
      : []),
    ...(!projectId && !siteId
      ? [
          {
            companyId,
            siteId: null,
            warehouse: {
              companyId,
              warehouseType: 'CENTRAL' as const,
              projectId: null,
            },
          },
        ]
      : []),
  ]);
}
