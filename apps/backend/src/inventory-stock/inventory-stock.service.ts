import { assertBatchCanEnterCompany } from '../material-batches/material-batch-scope.js';
import {
  inventoryLocationScope,
  locationScopeRelations,
  stockLocationFilters,
} from '../inventory-locations/inventory-location-scope.js';
import { Prisma } from '../generated/prisma/client.js';
import {
  byUnit,
  presentStock,
  stockPresentation,
} from '../inventory/inventory-analytics.js';
import { auditProject } from '../projects/project-audit.js';
import { uuid } from '../projects/project-input.js';
import {
  assertLocationAcceptsActivity,
  assertProjectOperations,
  ownerProjectId,
  serializable,
} from '../projects/project-policy.js';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service.js';
import { AuthorizationService } from '../auth/authorization.service.js';

type CreateStockDto = {
  batchId?: string;
  locationId?: string;
  requestKey?: string;
};

type PermissionCode = 'inventory_stock.read' | 'inventory_stock.create';

@Injectable()
export class InventoryStockService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorization: AuthorizationService,
  ) {}

  private requireUser(userId?: string): string {
    if (!userId) {
      throw new UnauthorizedException('Authentication required');
    }

    return userId;
  }

  private async getLocationScope(
    locationId: string,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    const location = await db.inventoryLocation.findUnique({
      where: { id: locationId },
      include: locationScopeRelations,
    });

    if (!location) {
      throw new NotFoundException('Inventory location not found');
    }

    return { location, scope: inventoryLocationScope(location) };
  }

  private async authorizeLocation(
    userId: string,
    locationId: string,
    permission: PermissionCode,
    db?: Prisma.TransactionClient,
  ) {
    const { scope, location } = await this.getLocationScope(locationId, db);

    await this.authorization.assertPermission(
      userId,
      permission,
      scope,
      ...(db ? ([db] as const) : []),
    );
    return location;
  }

  /**
   * Finds the locations for which the user has the
   * required permission, including COMPANY, PROJECT
   * and SITE scoped assignments.
   */
  private async getAccessibleLocationIds(
    userId: string,
    permission: PermissionCode,
  ): Promise<string[]> {
    const scopes = stockLocationFilters(
      await this.authorization.grants(userId, [permission]),
    );
    if (!scopes.length) return [];
    const locations = await this.prisma.inventoryLocation.findMany({
      where: { OR: scopes },
      select: { id: true },
    });
    return locations.map(({ id }) => id);
  }

  async create(data: CreateStockDto, userId?: string) {
    const actorId = this.requireUser(userId);

    if (
      !data ||
      typeof data.batchId !== 'string' ||
      typeof data.locationId !== 'string'
    ) {
      throw new BadRequestException('batchId and locationId are required');
    }

    const requestKey =
      data.requestKey === undefined
        ? undefined
        : uuid(data.requestKey, 'requestKey');
    const register = () =>
      serializable(this.prisma, async (tx) => {
        const location = await this.authorizeLocation(
          actorId,
          data.locationId!,
          'inventory_stock.create',
          tx,
        );
        const projectId = ownerProjectId(location);
        if (requestKey) {
          const previous = await tx.auditLog.findUnique({
            where: { id: requestKey },
          });
          if (previous) {
            const stock =
              previous.entityId &&
              (await tx.inventoryStock.findUnique({
                where: { id: previous.entityId },
              }));
            if (
              !stock ||
              previous.entityType !== 'InventoryStock' ||
              previous.action !== 'INVENTORY_STOCK_REGISTERED' ||
              previous.actorUserId !== actorId ||
              previous.companyId !== location.companyId ||
              stock.batchId !== data.batchId ||
              stock.locationId !== data.locationId
            )
              throw new ConflictException(
                'This request key was used for a different operation',
              );
            return stock;
          }
        }
        assertLocationAcceptsActivity(location);
        await assertProjectOperations(tx, [projectId], 'initiate');

        const batch = await tx.materialBatch.findUnique({
          where: { id: data.batchId },
          include: {
            material: { include: { category: true } },
            supplier: { select: { companyId: true, status: true } },
          },
        });
        if (!batch) throw new NotFoundException('Material batch not found');
        await assertBatchCanEnterCompany(tx, batch, location.companyId);
        if (
          !batch.isActive ||
          !batch.material.isActive ||
          !batch.material.category.isActive
        )
          throw new BadRequestException(
            'Batch, material, or category is inactive',
          );

        const stock = await tx.inventoryStock.create({
          data: {
            batchId: data.batchId!,
            locationId: data.locationId!,
            usableQuantity: 0,
            quarantinedQuantity: 0,
            damagedQuantity: 0,
          },
        });
        await auditProject(tx, {
          auditId: requestKey,
          actorUserId: actorId,
          companyId: location.companyId,
          projectId,
          entityId: stock.id,
          entityType: 'InventoryStock',
          action: 'INVENTORY_STOCK_REGISTERED',
          after: stock,
        });
        return stock;
      });
    try {
      return await register();
    } catch (error: unknown) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'P2002'
      ) {
        if (requestKey) {
          try {
            return await register();
          } catch (retry) {
            if (!(
              typeof retry === 'object' &&
              retry &&
              'code' in retry &&
              retry.code === 'P2002'
            ))
              throw retry;
          }
        }
        throw new ConflictException(
          'Stock record already exists for this batch and location',
        );
      }

      throw error;
    }
  }

  async findAll(userId?: string, locationId?: string, batchId?: string) {
    const actorId = this.requireUser(userId);

    let locationIds: string[];

    if (locationId) {
      await this.authorizeLocation(actorId, locationId, 'inventory_stock.read');

      locationIds = [locationId];
    } else {
      locationIds = await this.getAccessibleLocationIds(
        actorId,
        'inventory_stock.read',
      );
    }

    if (locationIds.length === 0) {
      return [];
    }

    return this.prisma.inventoryStock
      .findMany({
        where: {
          locationId: {
            in: locationIds,
          },
          ...(batchId ? { batchId } : {}),
        },
        include: legacyStock,
        orderBy: {
          updatedAt: 'desc',
        },
      })
      .then((rows) => rows.map(safeBatch));
  }

  async findOne(id: string, userId?: string) {
    const actorId = this.requireUser(userId);

    const stock = await this.prisma.inventoryStock.findUnique({
      where: { id },
      include: legacyStock,
    });

    if (!stock) {
      throw new NotFoundException('Inventory stock not found');
    }

    await this.authorizeLocation(
      actorId,
      stock.locationId,
      'inventory_stock.read',
    );

    return safeBatch(stock);
  }

  async getSummary(userId?: string, locationId?: string) {
    const actorId = this.requireUser(userId);

    let locationIds: string[];

    if (locationId) {
      await this.authorizeLocation(actorId, locationId, 'inventory_stock.read');

      locationIds = [locationId];
    } else {
      locationIds = await this.getAccessibleLocationIds(
        actorId,
        'inventory_stock.read',
      );
    }

    const stocks =
      locationIds.length === 0
        ? []
        : await this.prisma.inventoryStock.findMany({
            where: {
              locationId: {
                in: locationIds,
              },
            },
            include: stockPresentation,
          });
    const now = new Date();
    const breakdown = byUnit(stocks.map((row) => presentStock(row, now)));
    const single = breakdown.length === 1 ? breakdown[0].quantities : undefined;
    const legacy = (value: Prisma.Decimal | undefined) => {
      if (breakdown.length === 0) return 0;
      if (!value || !new Prisma.Decimal(value.toNumber()).eq(value))
        return null;
      return value.toNumber();
    };
    return {
      stockRecords: stocks.length,
      usableQuantity: legacy(single?.usableQuantity),
      quarantinedQuantity: legacy(single?.quarantinedQuantity),
      damagedQuantity: legacy(single?.damagedQuantity),
      totalQuantity: legacy(single?.physicalQuantity),
      byUnit: breakdown,
    };
  }
}

const legacyStock = {
  batch: {
    include: { material: true, supplier: { select: { companyId: true } } },
  },
  location: true,
} satisfies Prisma.InventoryStockInclude;

function safeBatch(
  stock: Prisma.InventoryStockGetPayload<{ include: typeof legacyStock }>,
) {
  const { supplier, ownerCompanyId, ...batch } = stock.batch;
  return {
    ...stock,
    batch: {
      ...batch,
      ownerCompanyId:
        ownerCompanyId === stock.location.companyId ? ownerCompanyId : null,
      supplierId:
        supplier?.companyId === stock.location.companyId
          ? batch.supplierId
          : null,
    },
  };
}
