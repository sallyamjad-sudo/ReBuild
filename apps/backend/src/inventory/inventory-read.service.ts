import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuthorizationService } from '../auth/authorization.service.js';
import { Prisma, StockMovementType } from '../generated/prisma/client.js';
import {
  inventoryLocationScope,
  stockLocationFilters,
} from '../inventory-locations/inventory-location-scope.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  calendarDate,
  choice,
  pagination,
  requiredText,
} from '../projects/project-input.js';
import {
  movementFields,
  movementOrder,
  movementScope,
} from '../stock-movements/stock-movements.service.js';
import { isCatalogAdministrator } from './catalog-authority.js';
import {
  byMaterial,
  byUnit,
  dayMs,
  expiringDays,
  inventoryAlerts,
  presentStock,
  recommend,
  stockPresentation,
  thresholdMaterial,
} from './inventory-analytics.js';
import { quantity, sum, todayUtc } from './inventory-quantities.js';
import {
  activeBatchFilter,
  activeLocationFilter,
  inventoryGrants,
  inventoryLocationFilters,
  locationPresentation,
  optionalId,
  presentLocation,
  referencePoint,
  straightLineKm,
} from './inventory-scope.js';

const isUuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const workspaceMovementFields = {
  ...movementFields,
  batch: {
    select: {
      material: { select: { name: true, code: true, baseUnit: true } },
    },
  },
} satisfies Prisma.StockMovementSelect;

type CsvValue = string | number | boolean | Prisma.Decimal | null | undefined;

export function csvCell(value: CsvValue) {
  const text = value == null ? '' : String(value);
  const safe = /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/u.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

function tableCsv(headers: string[], rows: CsvValue[][]) {
  return (
    [headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') +
    '\r\n'
  );
}

function stockFilters(
  query: Record<string, unknown>,
  location: Prisma.InventoryLocationWhereInput,
  now: Date,
): Prisma.InventoryStockWhereInput {
  const materialId = optionalId(query.materialId, 'materialId');
  const term =
    query.q === undefined ? undefined : requiredText(query.q, 'q', 160);
  const text = term && {
    contains: term.replace(/[\\%_]/g, '\\$&'),
    mode: 'insensitive' as const,
  };
  const filters: Prisma.InventoryStockWhereInput[] = [];
  if (text)
    filters.push({
      OR: [
        { batch: { batchCode: text } },
        { batch: { material: { name: text } } },
        { batch: { material: { code: text } } },
        { batch: { material: { category: { name: text } } } },
        { batch: { material: { category: { code: text } } } },
        { location: { company: { name: text } } },
        { location: { site: { name: text } } },
        {
          location: {
            site: { project: { OR: [{ name: text }, { code: text }] } },
          },
        },
        { location: { warehouse: { name: text } } },
        {
          location: {
            warehouse: { project: { OR: [{ name: text }, { code: text }] } },
          },
        },
        ...(term && isUuid.test(term) ? [{ id: term }] : []),
      ],
    });
  if (query.condition !== undefined) {
    const condition = choice(query.condition, 'condition', [
      'usable',
      'quarantined',
      'damaged',
    ]);
    filters.push({ [`${condition}Quantity`]: { gt: 0 } });
  }
  const active = { location: activeLocationFilter, batch: activeBatchFilter };
  if (query.status !== undefined)
    filters.push(
      choice(query.status, 'status', ['active', 'inactive']) === 'active'
        ? active
        : { NOT: active },
    );
  const today = todayUtc(now);
  const soon = new Date(today.getTime() + expiringDays * dayMs);
  if (query.expiration !== undefined) {
    const date = choice(query.expiration, 'expiration', [
      'none',
      'current',
      'expiring',
      'expired',
    ]);
    const expiry = {
      none: null,
      current: { gt: soon },
      expiring: { gte: today, lte: soon },
      expired: { lt: today },
    };
    filters.push({ batch: { expiresAt: expiry[date] } });
  }
  return {
    location,
    batchId: optionalId(query.batchId, 'batchId'),
    batch: {
      materialId,
      material: { categoryId: optionalId(query.categoryId, 'categoryId') },
    },
    AND: filters,
  };
}

type InventoryQuery = Record<string, unknown>;

@Injectable()
export class InventoryReadService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthorizationService,
  ) {}

  private read<T>(
    actor: string,
    query: InventoryQuery,
    run: (context: {
      tx: Prisma.TransactionClient;
      grants: Awaited<ReturnType<AuthorizationService['grants']>>;
      location: Prisma.InventoryLocationWhereInput;
      now: Date;
    }) => Promise<T>,
  ) {
    return this.prisma.$transaction(
      async (tx) => {
        const grants = await inventoryGrants(this.auth, tx, actor);
        const location = inventoryLocationFilters(
          grants.filter(({ code }) => code === 'inventory_stock.read'),
          query,
        );
        return run({ tx, grants, location, now: new Date() });
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        timeout: 15000,
      },
    );
  }

  context(actor: string) {
    return this.read(actor, {}, async ({ tx, grants, location }) => {
      const rows = await tx.inventoryLocation.findMany({
        where: location,
        select: locationPresentation,
        orderBy: { id: 'asc' },
      });
      const read = grants.filter(({ code }) => code === 'inventory_stock.read');
      const companyIds = [...new Set(read.map(({ companyId }) => companyId))];
      const companies = await tx.company.findMany({
        where: { id: { in: companyIds } },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      });
      const projects = await tx.project.findMany({
        where: {
          OR: read.map(({ companyId, projectId }) => ({
            companyId,
            id: projectId,
          })),
        },
        select: { id: true, name: true, status: true, companyId: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      });
      return {
        companies,
        projects,
        canManageCatalog: isCatalogAdministrator(actor, grants),
        locations: rows.map((row) => {
          const scope = inventoryLocationScope(row);
          return {
            ...presentLocation(row),
            capabilities: [
              ...new Set(
                grants
                  .filter((grant) => this.auth.applies(grant, scope))
                  .map(({ code }) => code),
              ),
            ],
          };
        }),
        companyCapabilities: grants
          .filter(({ projectId }) => !projectId)
          .map(({ code, companyId }) => ({ code, companyId })),
      };
    });
  }

  stock(actor: string, query: InventoryQuery) {
    const { page, pageSize, skip } = pagination(query);
    const order =
      query.sort === undefined
        ? 'updated'
        : choice(query.sort, 'sort', ['updated', 'name', 'quantity', 'expiry']);
    const direction =
      query.direction === undefined
        ? order === 'updated' || order === 'quantity'
          ? 'desc'
          : 'asc'
        : choice(query.direction, 'direction', ['asc', 'desc']);
    const orders = {
      updated: { updatedAt: direction },
      name: { batch: { material: { name: direction } } },
      quantity: { usableQuantity: direction },
      expiry: {
        batch: { expiresAt: { sort: direction, nulls: 'last' as const } },
      },
    } satisfies Record<string, Prisma.InventoryStockOrderByWithRelationInput>;
    return this.read(actor, query, async ({ tx, location, now }) => {
      const where = stockFilters(query, location, now);
      if (query.availability !== undefined) {
        const state = choice(query.availability, 'availability', [
          'available',
          'unavailable',
          'inconsistent',
        ]);
        // Prisma does not support filtering a row by a sum of related quantities.
        const candidates = await tx.inventoryStock.findMany({
          where,
          include: stockPresentation,
          orderBy: [orders[order], { id: 'asc' }],
        });
        const matching = candidates
          .map((row) => presentStock(row, now))
          .filter((row) =>
            state === 'inconsistent'
              ? row.issues.length > 0
              : row.availableQuantity.gt(0) === (state === 'available'),
          );
        return {
          items: matching.slice(skip, skip + pageSize),
          page,
          pageSize,
          total: matching.length,
        };
      }
      const [rows, total] = await Promise.all([
        tx.inventoryStock.findMany({
          where,
          include: stockPresentation,
          orderBy: [orders[order], { id: 'asc' }],
          skip,
          take: pageSize,
        }),
        tx.inventoryStock.count({ where }),
      ]);
      return {
        items: rows.map((row) => presentStock(row, now)),
        page,
        pageSize,
        total,
      };
    });
  }

  detail(actor: string, id: string) {
    return this.read(actor, {}, async ({ tx, grants, location, now }) => {
      const stock = await tx.inventoryStock.findFirst({
        where: { id, location },
        include: stockPresentation,
      });
      if (!stock) throw new NotFoundException('Inventory stock not found');
      const scope = inventoryLocationScope(stock.location);
      const pendingAdjustments = grants.some(
        (grant) =>
          grant.code === 'inventory.adjust' && this.auth.applies(grant, scope),
      )
        ? await tx.stockAdjustmentRequest.findMany({
            where: {
              requestedById: actor,
              inventoryStockId: id,
              locationId: stock.locationId,
              companyId: scope.companyId,
              kind: 'DIRECT',
              isOpen: true,
            },
            orderBy: { approvalRequest: { requestedAt: 'desc' } },
            select: {
              approvalRequestId: true,
              approvalRequest: { select: { requestedAt: true } },
            },
          })
        : [];
      return { ...presentStock(stock, now), pendingAdjustments };
    });
  }

  private movementWhere(
    grants: Awaited<ReturnType<AuthorizationService['grants']>>,
    location: Prisma.InventoryLocationWhereInput,
    query: InventoryQuery,
  ): Prisma.StockMovementWhereInput {
    const from =
      query.from === undefined ? undefined : calendarDate(query.from, 'from');
    const to =
      query.to === undefined ? undefined : calendarDate(query.to, 'to');
    if (from && to && from > to)
      throw new BadRequestException('End date cannot precede start date');
    const scopes = stockLocationFilters(
      grants.filter(({ code }) => code === 'stock_movement.read'),
    );
    return {
      batchId: optionalId(query.batchId, 'batchId'),
      movementType:
        query.type === undefined
          ? undefined
          : choice(query.type, 'type', Object.values(StockMovementType)),
      createdAt: { gte: from, lt: to && new Date(to.getTime() + dayMs) },
      AND: [
        movementScope(scopes),
        {
          OR: [{ sourceLocation: location }, { destinationLocation: location }],
        },
      ],
    };
  }

  movements(actor: string, query: InventoryQuery) {
    const { page, pageSize, skip } = pagination(query);
    return this.read(actor, query, async ({ tx, grants, location }) => {
      if (!grants.some(({ code }) => code === 'stock_movement.read'))
        throw new ForbiddenException('Movement history permission is required');
      const where = this.movementWhere(grants, location, query);
      const [items, total] = await Promise.all([
        tx.stockMovement.findMany({
          where,
          select: workspaceMovementFields,
          orderBy: movementOrder,
          skip,
          take: pageSize,
        }),
        tx.stockMovement.count({ where }),
      ]);
      return { items, total, page, pageSize };
    });
  }

  overview(actor: string, query: InventoryQuery) {
    return this.read(actor, query, async ({ tx, grants, location, now }) => {
      const [
        stocks,
        locations,
        thresholds,
        recentMovements,
        inbound,
        outbound,
      ] = await Promise.all([
        tx.inventoryStock.findMany({
          where: { location },
          include: stockPresentation,
        }),
        tx.inventoryLocation.findMany({
          where: location,
          select: locationPresentation,
          orderBy: { id: 'asc' },
        }),
        tx.inventoryStockThreshold.findMany({
          where: { location },
          include: { material: thresholdMaterial },
        }),
        tx.stockMovement.findMany({
          where: this.movementWhere(grants, location, {}),
          select: workspaceMovementFields,
          orderBy: movementOrder,
          take: 10,
        }),
        tx.stockMovement.groupBy({
          by: ['batchId', 'destinationLocationId'],
          _max: { createdAt: true },
          where: { destinationLocation: location },
        }),
        tx.stockMovement.groupBy({
          by: ['batchId', 'sourceLocationId'],
          _max: { createdAt: true },
          where: { sourceLocation: location },
        }),
      ]);
      const lastMovements = new Map<string, Date>();
      for (const { batchId, destinationLocationId, _max } of inbound)
        if (_max.createdAt)
          lastMovements.set(
            `${batchId}:${destinationLocationId}`,
            _max.createdAt,
          );
      for (const { batchId, sourceLocationId, _max } of outbound) {
        const key = `${batchId}:${sourceLocationId}`;
        const previous = lastMovements.get(key);
        if (_max.createdAt && (!previous || _max.createdAt > previous))
          lastMovements.set(key, _max.createdAt);
      }
      const rows = stocks.map((row) => presentStock(row, now));
      const locationRows = new Map<string, typeof rows>();
      for (const row of rows) {
        const group = locationRows.get(row.location.id) ?? [];
        group.push(row);
        locationRows.set(row.location.id, group);
      }
      const alerts = inventoryAlerts(
        rows,
        locations,
        thresholds,
        lastMovements,
        now,
      );
      return {
        asOf: now,
        counts: {
          stockRecords: rows.length,
          batches: new Set(rows.map(({ batch }) => batch.id)).size,
          materials: new Set(rows.map(({ batch }) => batch.materialId)).size,
          locations: locations.length,
        },
        byUnit: byUnit(rows),
        byMaterial: byMaterial(rows),
        recentMovements,
        alerts,
        locations: locations.map((item) => {
          const local = locationRows.get(item.id) ?? [];
          return {
            ...presentLocation(item),
            stockRecords: local.length,
            byUnit: byUnit(local),
            byMaterial: byMaterial(local),
          };
        }),
        thresholds: thresholds.map(
          ({ material, locationId, minimumQuantity }) => ({
            material,
            locationId,
            minimumQuantity,
          }),
        ),
      };
    });
  }

  nearby(actor: string, query: InventoryQuery) {
    const reference = referencePoint(query);
    const order =
      query.rank === undefined
        ? 'distance'
        : choice(query.rank, 'rank', ['distance', 'quantity']);
    return this.read(actor, query, async ({ tx, location, now }) => {
      const materialId = optionalId(query.materialId, 'materialId');
      const [locations, stocks] = await Promise.all([
        tx.inventoryLocation.findMany({
          where: location,
          select: locationPresentation,
        }),
        materialId
          ? tx.inventoryStock.findMany({
              where: { location, batch: { materialId } },
              include: stockPresentation,
            })
          : [],
      ]);
      const balances = new Map<string, Prisma.Decimal>();
      for (const stock of stocks) {
        const row = presentStock(stock, now);
        if (row.availableQuantity.gt(0))
          balances.set(
            row.location.id,
            sum([
              balances.get(row.location.id) ?? new Prisma.Decimal(0),
              row.availableQuantity,
            ]),
          );
      }
      const rows = locations
        .filter((row) => !materialId || balances.has(row.id))
        .map((row) => {
          const item = presentLocation(row);
          const positioned = item.latitude != null && item.longitude != null;
          const distanceKm =
            positioned && reference
              ? straightLineKm(reference, {
                  latitude: Number(item.latitude),
                  longitude: Number(item.longitude),
                })
              : null;
          return {
            ...item,
            availableQuantity: balances.get(item.id) ?? null,
            distanceKm,
            positioned,
          };
        });
      const distance = (row: (typeof rows)[number]) =>
        row.distanceKm ?? Number.MAX_VALUE;
      const free = (row: (typeof rows)[number]) =>
        row.availableQuantity ?? new Prisma.Decimal(0);
      rows.sort(
        (a, b) =>
          (order === 'distance'
            ? distance(a) - distance(b) || free(b).comparedTo(free(a))
            : free(b).comparedTo(free(a)) || distance(a) - distance(b)) ||
          a.name.localeCompare(b.name) ||
          a.id.localeCompare(b.id),
      );
      return {
        items: rows.filter(({ positioned }) => positioned),
        missingCoordinates: rows.filter(({ positioned }) => !positioned),
      };
    });
  }

  recommendations(actor: string, query: InventoryQuery) {
    const strategy = choice(query.strategy, 'strategy', ['FIFO', 'FEFO']);
    const materialId = optionalId(query.materialId, 'materialId');
    if (!materialId) throw new BadRequestException('Select a material');
    const required = quantity(query.quantity);
    return this.read(actor, query, async ({ tx, location, now }) => {
      const [stocks, receipts] = await Promise.all([
        tx.inventoryStock.findMany({
          where: {
            location: { AND: [location, activeLocationFilter] },
            batch: {
              ...activeBatchFilter,
              materialId,
              OR: [{ expiresAt: null }, { expiresAt: { gte: todayUtc(now) } }],
            },
            usableQuantity: { gt: 0 },
          },
          include: stockPresentation,
        }),
        tx.stockMovement.groupBy({
          by: ['batchId', 'destinationLocationId'],
          _min: { createdAt: true },
          where: {
            movementType: 'RECEIPT',
            destinationLocation: location,
            batch: { materialId },
          },
        }),
      ]);
      const dateByBatchLocation = new Map(
        receipts.flatMap(({ batchId, destinationLocationId, _min }) =>
          _min.createdAt
            ? [[`${batchId}:${destinationLocationId}`, _min.createdAt] as const]
            : [],
        ),
      );
      return recommend(
        stocks.map((row) => presentStock(row, now)),
        required,
        strategy,
        dateByBatchLocation,
      );
    });
  }

  export(actor: string, query: InventoryQuery) {
    const report = choice(query.report, 'report', [
      'stock',
      'availability',
      'expiration',
      'movements',
      'discrepancies',
    ]);
    return this.read(actor, query, async ({ tx, grants, location, now }) => {
      if (report === 'movements') {
        if (!grants.some(({ code }) => code === 'stock_movement.read'))
          throw new ForbiddenException(
            'Movement history permission is required',
          );
        const rows = await tx.stockMovement.findMany({
          where: this.movementWhere(grants, location, query),
          select: workspaceMovementFields,
          orderBy: movementOrder,
        });
        return tableCsv(
          [
            'Movement ID',
            'Reference',
            'Batch ID',
            'Material',
            'Type',
            'Quantity',
            'Unit',
            'Condition',
            'Source ID',
            'Destination ID',
            'Reason',
            'Timestamp',
          ],
          rows.map((r) => [
            r.id,
            r.referenceId,
            r.batchId,
            r.batch.material.code,
            r.movementType,
            r.quantity,
            r.batch.material.baseUnit,
            r.condition,
            r.sourceLocationId,
            r.destinationLocationId,
            r.reason,
            r.createdAt.toISOString(),
          ]),
        );
      }
      if (report === 'discrepancies') {
        const scopes = grants.filter(
          ({ code }) => code === 'inventory.inspection.read',
        );
        if (!scopes.length)
          throw new ForbiddenException(
            'Inspection history permission is required',
          );
        const rows = await tx.inventoryInspection.findMany({
          where: {
            inventoryStock: {
              location: {
                AND: [location, { OR: stockLocationFilters(scopes) }],
              },
            },
          },
          orderBy: [{ inspectedAt: 'desc' }, { id: 'asc' }],
        });
        return tableCsv(
          [
            'Inspection',
            'Stock ID',
            'Status',
            'Recorded',
            'Observed',
            'Difference',
            'Recorded conditions',
            'Observed conditions',
            'Notes',
            'Timestamp',
          ],
          rows
            .filter((r) =>
              r.recordedConditions && r.observedConditions
                ? JSON.stringify(r.recordedConditions) !==
                  JSON.stringify(r.observedConditions)
                : r.recordedQuantity &&
                  r.observedQuantity &&
                  !r.observedQuantity.eq(r.recordedQuantity),
            )
            .map((r) => [
              r.id,
              r.inventoryStockId,
              r.status,
              r.recordedQuantity,
              r.observedQuantity,
              r.recordedQuantity && r.observedQuantity
                ? r.observedQuantity.minus(r.recordedQuantity)
                : undefined,
              JSON.stringify(r.recordedConditions),
              JSON.stringify(r.observedConditions),
              r.conditionNotes,
              r.inspectedAt.toISOString(),
            ]),
        );
      }
      const where = stockFilters(query, location, now);
      if (report === 'expiration')
        where.AND = [
          ...(Array.isArray(where.AND) ? where.AND : []),
          { batch: { expiresAt: { not: null } } },
        ];
      const rows = (
        await tx.inventoryStock.findMany({
          where,
          include: stockPresentation,
          orderBy: { id: 'asc' },
        })
      ).map((row) => presentStock(row, now));
      if (report === 'availability') {
        const groups = new Map<string, typeof rows>();
        for (const row of rows) {
          const group = groups.get(row.location.id) ?? [];
          group.push(row);
          groups.set(row.location.id, group);
        }
        return tableCsv(
          [
            'Company',
            'Location',
            'Material code',
            'Material',
            'Unit',
            'Usable',
            'Allocated',
            'Reserved',
            'Free',
            'Available',
            'Physical',
          ],
          [...groups.values()].flatMap((stock) =>
            byMaterial(stock).map(({ material, quantities: q }) => [
              stock[0].location.company.name,
              stock[0].location.name,
              material.code,
              material.name,
              material.baseUnit,
              q.usableQuantity,
              q.allocatedQuantity,
              q.reservedQuantity,
              q.freeQuantity,
              q.availableQuantity,
              q.physicalQuantity,
            ]),
          ),
        );
      }
      return tableCsv(
        [
          'Company',
          'Location',
          'Material code',
          'Material',
          'Unit',
          'Batch',
          'Physical',
          'Usable',
          'Quarantined',
          'Damaged',
          'Allocated',
          'Reserved',
          'Free',
          'Available',
          'Expires UTC',
          'Issues',
        ],
        rows.map((r) => [
          r.location.company.name,
          r.location.name,
          r.batch.material.code,
          r.batch.material.name,
          r.batch.material.baseUnit,
          r.batch.batchCode,
          r.physicalQuantity,
          r.usableQuantity,
          r.quarantinedQuantity,
          r.damagedQuantity,
          r.allocatedQuantity,
          r.reservedQuantity,
          r.freeQuantity,
          r.availableQuantity,
          r.batch.expiresAt?.toISOString().slice(0, 10),
          r.issues.join('. '),
        ]),
      );
    });
  }
}
