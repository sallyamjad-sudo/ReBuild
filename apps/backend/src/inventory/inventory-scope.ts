import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { AuthorizationService } from '../auth/authorization.service.js';
import { stockLocationFilters } from '../inventory-locations/inventory-location-scope.js';
import type { Prisma } from '../generated/prisma/client.js';
import { uuid } from '../projects/project-input.js';
import { locationAcceptsActivity, projectAllowsOperation } from '../projects/project-policy.js';

export const accessCodes = [
  'inventory_stock.read',
  'inventory_stock.create',
  'stock_movement.read',
  'stock_movement.create',
  'inventory.adjust',
  'inventory.threshold.manage',
  'inventory.inspection.read',
  'inventory.inspection.count',
  'inventory.inspection.review',
  'material_batches.read',
  'material_batches.create',
  'material_batches.update',
  'inventory.catalog.manage',
] as const;

export const locationPresentation = {
  id: true,
  isActive: true,
  companyId: true,
  siteId: true,
  warehouseId: true,
  company: { select: { id: true, name: true } },
  site: {
    select: {
      id: true,
      name: true,
      projectId: true,
      status: true,
      latitude: true,
      longitude: true,
      project: {
        select: { id: true, name: true, status: true, companyId: true },
      },
    },
  },
  warehouse: {
    select: {
      id: true,
      name: true,
      companyId: true,
      projectId: true,
      warehouseType: true,
      latitude: true,
      longitude: true,
      isActive: true,
      project: {
        select: { id: true, name: true, status: true, companyId: true },
      },
    },
  },
} satisfies Prisma.InventoryLocationSelect;

export type ScopedLocation = Prisma.InventoryLocationGetPayload<{
  select: typeof locationPresentation;
}>;

export function operational(location: ScopedLocation) {
  const status = location.site?.project.status ?? location.warehouse?.project?.status;
  return locationAcceptsActivity(location) && (!status || projectAllowsOperation(status, 'initiate'));
}

export function presentLocation(location: ScopedLocation) {
  const place = location.site ?? location.warehouse;
  const canOperate = locationAcceptsActivity(location);
  const status = place?.project?.status;
  return {
    id: location.id,
    company: location.company,
    project: place?.project,
    name: place?.name ?? 'Inventory location',
    kind: location.site
      ? ('site' as const)
      : location.warehouse?.warehouseType === 'CENTRAL'
        ? ('central' as const)
        : ('warehouse' as const),
    latitude: place?.latitude,
    longitude: place?.longitude,
    active: operational(location),
    canConfigure: canOperate && (!status || projectAllowsOperation(status, 'configure')),
    canSettle: canOperate && (!status || projectAllowsOperation(status, 'settle')),
    canReview: !status || projectAllowsOperation(status, 'settle'),
  };
}

export function optionalId(value: unknown, field: string) {
  return value === undefined ? undefined : uuid(value, field);
}

export function inventoryLocationFilters(
  scopes: Parameters<typeof stockLocationFilters>[0],
  query: Record<string, unknown>,
): Prisma.InventoryLocationWhereInput {
  return {
    id: optionalId(query.locationId, 'locationId'),
    companyId: optionalId(query.companyId, 'companyId'),
    siteId: optionalId(query.siteId, 'siteId'),
    warehouseId: optionalId(query.warehouseId, 'warehouseId'),
    AND: [
      { OR: stockLocationFilters(scopes) },
      ...(query.projectId === undefined
        ? []
        : [
            {
              OR: [
                { site: { projectId: uuid(query.projectId, 'projectId') } },
                {
                  warehouse: { projectId: uuid(query.projectId, 'projectId') },
                },
              ],
            },
          ]),
    ],
  };
}

export async function inventoryGrants(
  auth: AuthorizationService,
  db: Prisma.TransactionClient,
  actor: string,
) {
  const grants = await auth.grants(actor, accessCodes, db);
  if (!grants.some(({ code }) => code === 'inventory_stock.read'))
    throw new ForbiddenException('Inventory access is required');
  return grants;
}

export const activeLocationFilter: Prisma.InventoryLocationWhereInput = {
  isActive: true,
  OR: [
    { site: { status: 'ACTIVE', project: { status: 'ACTIVE' } } },
    { warehouse: { isActive: true, warehouseType: 'CENTRAL' } },
    { warehouse: { isActive: true, project: { status: 'ACTIVE' } } },
  ],
};

export const activeBatchFilter: Prisma.MaterialBatchWhereInput = {
  isActive: true,
  material: { isActive: true, category: { isActive: true } },
};

export function referencePoint(query: Record<string, unknown>) {
  const { latitude, longitude } = query;
  if (latitude === undefined && longitude === undefined) return;
  const read = (value: unknown, limit: number) => {
    if (
      typeof value !== 'string' ||
      !/^-?\d+(\.\d+)?$/.test(value) ||
      Math.abs(Number(value)) > limit
    )
      throw new BadRequestException('Enter valid reference coordinates');
    return Number(value);
  };
  return { latitude: read(latitude, 90), longitude: read(longitude, 180) };
}

type Point = { latitude: number; longitude: number };

export function straightLineKm(a: Point, b: Point) {
  const radians = Math.PI / 180;
  const h =
    Math.sin(((b.latitude - a.latitude) * radians) / 2) ** 2 +
    Math.cos(a.latitude * radians) *
      Math.cos(b.latitude * radians) *
      Math.sin(((b.longitude - a.longitude) * radians) / 2) ** 2;
  return 6371.0088 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}
