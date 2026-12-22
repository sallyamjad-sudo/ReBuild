import { linkedDemand, purchasedCoverage } from '../project-fulfillment/commitment-balance.js';
import { createHash } from 'node:crypto';
import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { AuthorizationService } from '../auth/authorization.service.js';
import { stockLocationFilters } from '../inventory-locations/inventory-location-scope.js';
import { availability, isExpired, sum, todayUtc } from '../inventory/inventory-quantities.js';
import { assertProjectOperation } from '../projects/project-policy.js';
import { Prisma } from '../generated/prisma/client.js';
import { compileRequirements, matchingMaterial } from './technical-requirements.js';

export const matchingItemRelations = {
  request: true, materialDemands: linkedDemand,
  material: { include: matchingMaterial },
} satisfies Prisma.MaterialRequestItemInclude;
export type MatchingItem = Prisma.MaterialRequestItemGetPayload<{ include: typeof matchingItemRelations }>;

export const stockDetails = {
  batch: { include: { material: true } },
  location: { include: { site: true, warehouse: true } },
} satisfies Prisma.InventoryStockInclude;

const stockWithCommitments = {
  ...stockDetails,
  projectAllocations: {
    orderBy: { id: 'asc' },
    select: { id: true, projectId: true, quantity: true, project: { select: { companyId: true } } },
  },
  reservations: {
    where: { status: 'ACTIVE' },
    orderBy: { id: 'asc' },
    select: { id: true, projectAllocationId: true, quantity: true,
      requestItem: { select: { request: { select: { companyId: true, projectId: true } } } } },
  },
} satisfies Prisma.InventoryStockInclude;

export function fingerprint(data: unknown) {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

export async function authorizeDestination(
  db: Prisma.TransactionClient,
  auth: AuthorizationService,
  actor: string,
  item: Pick<MatchingItem, 'request'>,
  operation: 'run' | 'confirm' | 'read',
) {
  const { companyId, projectId, siteId } = item.request;
  const [project, site] = await Promise.all([
    db.project.findUnique({ where: { id: projectId } }),
    db.site.findUnique({ where: { id: siteId } }),
  ]);
  if (!project || project.companyId !== companyId || !site || site.projectId !== projectId) {
    throw new ForbiddenException('Invalid material request scope');
  }
  await auth.assertPermission(actor, `material_matching.${operation}`, { companyId, projectId, siteId }, db);
  if (operation !== 'read') {
    assertProjectOperation(project, 'initiate');
    if (site.status !== 'ACTIVE') throw new ConflictException('Destination site is inactive');
  }
  return site;
}

export async function loadMatchingItem(db: Prisma.TransactionClient, id: string) {
  const item = await db.materialRequestItem.findUnique({
    where: { id }, include: matchingItemRelations,
  });
  if (!item) throw new NotFoundException('Material request item not found');
  return item;
}

export async function loadMatchingContext(
  db: Prisma.TransactionClient,
  auth: AuthorizationService,
  actor: string,
  item: MatchingItem,
  operation: 'run' | 'confirm',
  authorizedSite?: Awaited<ReturnType<typeof authorizeDestination>>,
) {
  const site = authorizedSite ?? await authorizeDestination(db, auth, actor, item, operation);
  if (!['SUBMITTED', 'PARTIALLY_FULFILLED'].includes(item.request.status)) {
    throw new ConflictException('Material request must be submitted and open for reservations');
  }
  if (!item.material.isActive || !item.material.category.isActive || item.unit !== item.material.baseUnit) {
    throw new ConflictException('Requested material or category is inactive, or its unit changed');
  }
  const technical = compileRequirements(item.technicalRequirements, item.material);
  const covered = await db.reservation.findMany({
    where: { requestItemId: item.id, status: { in: ['ACTIVE', 'IN_TRANSIT', 'CONSUMED'] } },
    orderBy: { id: 'asc' },
    select: { id: true, status: true, quantity: true, inventoryStock: {
      select: { batchId: true, batch: { select: { materialId: true } }, location: { select: { companyId: true } } },
    } },
  });
  const batchIds = new Set(covered.map((row) => row.inventoryStock.batchId));
  const alreadyCovered = sum(covered.map((row) => row.quantity)).plus(purchasedCoverage(item));
  if (covered.some((row) =>
    row.quantity.lte(0) || row.inventoryStock.batch.materialId !== item.materialId ||
    row.inventoryStock.location.companyId !== item.request.companyId) ||
    alreadyCovered.gt(item.requestedQuantity) || (item.singleBatchOnly && batchIds.size > 1)) {
    throw new ConflictException('Request has inconsistent reservation commitments');
  }
  const sourceScopes = stockLocationFilters(
    await auth.grants(actor, ['reservation.create'], db, item.request.companyId),
  );
  const demand = item.requestedQuantity.minus(alreadyCovered);
  return { item, site, technical, demand, alreadyCovered, sourceScopes,
    committedBatchId: item.singleBatchOnly ? [...batchIds][0] : undefined,
    requestEvidence: fingerprint({
      companyId: item.request.companyId, projectId: item.request.projectId, siteId: site.id,
      materialId: item.materialId, unit: item.unit, requiredByDate: item.request.requiredByDate,
      singleBatchOnly: item.singleBatchOnly, requestedQuantity: item.requestedQuantity,
      requirements: technical.requirements, covered,
    }),
  };
}

export type MatchingContext = Awaited<ReturnType<typeof loadMatchingContext>>;

function expiryDeadline(context: MatchingContext, now: Date) {
  const { requiredByDate } = context.item.request;
  return requiredByDate && !isExpired(requiredByDate, now) ? requiredByDate : todayUtc(now);
}

function stockWhere(context: MatchingContext, now: Date) {
  const { companyId } = context.item.request;
  return {
    batchId: context.committedBatchId,
    batch: {
      isActive: true,
      material: { isActive: true, category: { isActive: true }, baseUnit: context.item.unit },
      AND: [
        { OR: [{ ownerCompanyId: null }, { ownerCompanyId: companyId }] },
        { OR: [{ supplierId: null }, { supplier: { companyId, status: 'ACTIVE' } }] },
        { OR: [{ expiresAt: null }, { expiresAt: { gte: expiryDeadline(context, now) } }] },
      ],
    },
    location: {
      AND: [{ OR: context.sourceScopes }],
      companyId,
      isActive: true,
      OR: [
        { warehouseId: null, site: { status: 'ACTIVE', project: { companyId, status: 'ACTIVE' } } },
        { siteId: null, warehouse: { companyId, isActive: true, warehouseType: 'CENTRAL', projectId: null } },
        { siteId: null, warehouse: { companyId, isActive: true, warehouseType: 'PROJECT',
          project: { companyId, status: 'ACTIVE' } } },
      ],
    },
    usableQuantity: { gt: 0 },
  } satisfies Prisma.InventoryStockWhereInput;
}

function evaluateStock(
  stock: Prisma.InventoryStockGetPayload<{ include: typeof stockWithCommitments }>,
  context: MatchingContext,
) {
  const { companyId, projectId } = context.item.request;
  const balances = availability(stock);
  const allocationById = new Map(stock.projectAllocations.map((row) => [row.id, row]));
  if (balances.issues.length || stock.projectAllocations.some((row) => row.project.companyId !== companyId) ||
    stock.reservations.some((row) =>
      row.requestItem.request.companyId !== companyId || (row.projectAllocationId !== null &&
        allocationById.get(row.projectAllocationId)?.projectId !== row.requestItem.request.projectId))) return null;
  const own = stock.projectAllocations.flatMap((row, index) =>
    row.projectId === projectId ? [{ id: row.id, available: balances.allocationBalances[index].remainingQuantity }] : []);
  const ownAvailable = sum(own.map((row) => row.available));
  const eligibleQuantity = sum([balances.freeQuantity, ownAvailable]);
  if (eligibleQuantity.lte(0)) return null;
  return {
    stock, eligibleQuantity, ownAvailable, own, free: balances.freeQuantity,
    evidence: fingerprint({
      batchId: stock.batchId, locationId: stock.locationId, expiry: stock.batch.expiresAt,
      supplierId: stock.batch.supplierId, ownerCompanyId: stock.batch.ownerCompanyId,
      usable: stock.usableQuantity, allocations: stock.projectAllocations, reservations: stock.reservations,
    }),
  };
}

export async function eligibleExactStock(
  db: Prisma.TransactionClient,
  context: MatchingContext,
  now: Date,
  stockIds?: string[],
) {
  if (!context.sourceScopes.length) return [];
  const technical = context.technical.evaluate(context.item.material);
  if (!technical.compatible) return [];
  const filters = stockWhere(context, now);
  const stocks = await db.inventoryStock.findMany({
    where: {
      ...filters,
      id: stockIds ? { in: stockIds } : undefined,
      batch: { ...filters.batch, materialId: context.item.materialId },
    },
    include: stockWithCommitments,
  });
  return stocks.flatMap((stock) => {
    if ((context.committedBatchId && stock.batchId !== context.committedBatchId) ||
      (stock.batch.expiresAt && stock.batch.expiresAt < expiryDeadline(context, now))) return [];
    const result = evaluateStock(stock, context);
    return result ? [{ ...result, technical, technicalEvidence: fingerprint(technical) }] : [];
  });
}

export async function discoverAlternatives(db: Prisma.TransactionClient, context: MatchingContext, now: Date) {
  if (!context.technical.requirements?.allowAlternatives || !context.sourceScopes.length || context.committedBatchId) return [];
  const possible = await db.material.findMany({
    where: {
      id: { not: context.item.materialId },
      categoryId: context.item.material.categoryId,
      materialBatchs: { some: { inventoryStocks: { some: stockWhere(context, now) } } },
    },
    include: matchingMaterial,
    orderBy: { id: 'asc' },
    take: 64,
  });
  return possible.map((material) => ({ material, technical: context.technical.evaluate(material) }));
}
