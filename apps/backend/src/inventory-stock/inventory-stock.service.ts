import { assertBatchCanEnterCompany } from '../material-batches/material-batch-scope.js';
import { inventoryLocationScope, locationScopeRelations, stockLocationFilters } from '../inventory-locations/inventory-location-scope.js';
import type { Prisma } from '../generated/prisma/client.js';
import { assertLocationAcceptsActivity, assertProjectOperations, ownerProjectId, serializable } from '../projects/project-policy.js';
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
};

type PermissionCode =
  | 'inventory_stock.read'
  | 'inventory_stock.create';

@Injectable()
export class InventoryStockService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorization: AuthorizationService,
  ) {}

  private requireUser(userId?: string): string {
    if (!userId) {
      throw new UnauthorizedException(
        'Authentication required',
      );
    }

    return userId;
  }

  private async getLocationScope(locationId: string, db: Prisma.TransactionClient = this.prisma) {
    const location =
      await db.inventoryLocation.findUnique({
        where: { id: locationId },
        include: locationScopeRelations,
      });

    if (!location) {
      throw new NotFoundException(
        'Inventory location not found',
      );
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
      ...(db ? [db] as const : []),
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
    const scopes = stockLocationFilters(await this.authorization.grants(userId, [permission]));
    if (!scopes.length) return [];
    const locations = await this.prisma.inventoryLocation.findMany({ where: { OR: scopes }, select: { id: true } });
    return locations.map(({ id }) => id);
  }

  async create(data: CreateStockDto, userId?: string) {
    const actorId = this.requireUser(userId);

    if (
      !data ||
      typeof data.batchId !== 'string' ||
      typeof data.locationId !== 'string'
    ) {
      throw new BadRequestException(
        'batchId and locationId are required',
      );
    }

    try {
      return await serializable(this.prisma, async (tx) => {
        const location = await this.authorizeLocation(actorId, data.locationId!, 'inventory_stock.create', tx);
        assertLocationAcceptsActivity(location);
        await assertProjectOperations(tx, [ownerProjectId(location)], 'initiate');

        const batch = await tx.materialBatch.findUnique({ where: { id: data.batchId }, include: { material: true, supplier: { select: { companyId: true, status: true } } } });
        if (!batch) throw new NotFoundException('Material batch not found');
        await assertBatchCanEnterCompany(tx, batch, location.companyId);
        if (!batch.material.isActive) throw new BadRequestException('Material is inactive');

        return tx.inventoryStock.create({
          data: { batchId: data.batchId!, locationId: data.locationId!, usableQuantity: 0, quarantinedQuantity: 0, damagedQuantity: 0 },
        });
      });
    } catch (error: unknown) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'Stock record already exists for this batch and location',
        );
      }

      throw error;
    }
  }

  async findAll(
    userId?: string,
    locationId?: string,
    batchId?: string,
  ) {
    const actorId = this.requireUser(userId);

    let locationIds: string[];

    if (locationId) {
      await this.authorizeLocation(
        actorId,
        locationId,
        'inventory_stock.read',
      );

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

    return this.prisma.inventoryStock.findMany({
      where: {
        locationId: {
          in: locationIds,
        },
        ...(batchId ? { batchId } : {}),
      },
      include: {
        batch: {
          include: {
            material: true,
          },
        },
        location: true,
      },
      orderBy: {
        updatedAt: 'desc',
      },
    });
  }

  async findOne(id: string, userId?: string) {
    const actorId = this.requireUser(userId);

    const stock =
      await this.prisma.inventoryStock.findUnique({
        where: { id },
        include: {
          batch: {
            include: {
              material: true,
            },
          },
          location: true,
        },
      });

    if (!stock) {
      throw new NotFoundException(
        'Inventory stock not found',
      );
    }

    await this.authorizeLocation(
      actorId,
      stock.locationId,
      'inventory_stock.read',
    );

    return stock;
  }

  async getSummary(
    userId?: string,
    locationId?: string,
  ) {
    const actorId = this.requireUser(userId);

    let locationIds: string[];

    if (locationId) {
      await this.authorizeLocation(
        actorId,
        locationId,
        'inventory_stock.read',
      );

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
          });

    let usable = 0;
    let quarantined = 0;
    let damaged = 0;

    for (const stock of stocks) {
      usable += Number(stock.usableQuantity);
      quarantined += Number(stock.quarantinedQuantity);
      damaged += Number(stock.damagedQuantity);
    }

    return {
      stockRecords: stocks.length,
      usableQuantity: usable,
      quarantinedQuantity: quarantined,
      damagedQuantity: damaged,
      totalQuantity: usable + quarantined + damaged,
      note: 'Quantities may use different material units',
    };
  }
}
