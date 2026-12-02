import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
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

  private async getLocationScope(locationId: string) {
    const location =
      await this.prisma.inventoryLocation.findUnique({
        where: { id: locationId },
        include: {
          site: {
            include: {
              project: true,
            },
          },
          warehouse: true,
        },
      });

    if (!location) {
      throw new NotFoundException(
        'Inventory location not found',
      );
    }

    if (
      (location.site &&
        (location.site.project.companyId !==
          location.companyId ||
          location.site.projectId !==
            location.site.project.id)) ||
      (location.warehouse &&
        location.warehouse.companyId !==
          location.companyId)
    ) {
      throw new ForbiddenException(
        'Invalid inventory location scope',
      );
    }

    return {
      companyId: location.companyId,
      projectId: location.site?.projectId,
      siteId: location.siteId ?? undefined,
    };
  }

  private async authorizeLocation(
    userId: string,
    locationId: string,
    permission: PermissionCode,
  ) {
    const scope = await this.getLocationScope(locationId);

    await this.authorization.assertPermission(
      userId,
      permission,
      scope,
    );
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
    const memberships =
      await this.prisma.companyMember.findMany({
        where: {
          userId,
          status: 'ACTIVE',
          company: {
            status: 'ACTIVE',
          },
        },
        include: {
          roleAssignments: {
            where: {
              isActive: true,
            },
            include: {
              role: {
                include: {
                  rolePermissions: {
                    include: {
                      permission: true,
                    },
                  },
                },
              },
            },
          },
        },
      });

    const now = new Date();

    const companyIds = new Set<string>();
    const projectScopes = new Map<string, Set<string>>();
    const siteScopes = new Map<string, Set<string>>();

    for (const membership of memberships) {
      for (const assignment of membership.roleAssignments) {
        if (
          assignment.expiresAt &&
          assignment.expiresAt <= now
        ) {
          continue;
        }

        if (
          !assignment.role.isActive ||
          assignment.role.companyId !==
            membership.companyId
        ) {
          continue;
        }

        const hasPermission =
          assignment.role.rolePermissions.some(
            (rolePermission) =>
              rolePermission.permission.isActive &&
              rolePermission.permission.code === permission,
          );

        if (!hasPermission) {
          continue;
        }

        if (assignment.scopeType === 'COMPANY') {
          companyIds.add(membership.companyId);
        }

        if (
          assignment.scopeType === 'PROJECT' &&
          assignment.projectId
        ) {
          const projects =
            projectScopes.get(membership.companyId) ??
            new Set<string>();

          projects.add(assignment.projectId);
          projectScopes.set(
            membership.companyId,
            projects,
          );
        }

        if (
          assignment.scopeType === 'SITE' &&
          assignment.siteId
        ) {
          const sites =
            siteScopes.get(membership.companyId) ??
            new Set<string>();

          sites.add(assignment.siteId);
          siteScopes.set(membership.companyId, sites);
        }
      }
    }

    const eligibleCompanyIds = new Set([
      ...companyIds,
      ...projectScopes.keys(),
      ...siteScopes.keys(),
    ]);

    if (eligibleCompanyIds.size === 0) {
      return [];
    }

    const locations =
      await this.prisma.inventoryLocation.findMany({
        where: {
          companyId: {
            in: [...eligibleCompanyIds],
          },
        },
        include: {
          site: {
            include: {
              project: true,
            },
          },
          warehouse: true,
        },
      });

    return locations
      .filter((location) => {
        if (
          (location.site &&
            location.site.project.companyId !==
              location.companyId) ||
          (location.warehouse &&
            location.warehouse.companyId !==
              location.companyId)
        ) {
          return false;
        }

        if (companyIds.has(location.companyId)) {
          return true;
        }

        if (
          location.site &&
          projectScopes
            .get(location.companyId)
            ?.has(location.site.projectId)
        ) {
          return true;
        }

        if (
          location.siteId &&
          siteScopes
            .get(location.companyId)
            ?.has(location.siteId)
        ) {
          return true;
        }

        return false;
      })
      .map((location) => location.id);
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

    // Authorization occurs before modifying data.
    await this.authorizeLocation(
      actorId,
      data.locationId,
      'inventory_stock.create',
    );

    const batch =
      await this.prisma.materialBatch.findUnique({
        where: { id: data.batchId },
        include: {
          material: true,
        },
      });

    if (!batch) {
      throw new NotFoundException(
        'Material batch not found',
      );
    }

    if (!batch.material.isActive) {
      throw new BadRequestException(
        'Material is inactive',
      );
    }

    const location =
      await this.prisma.inventoryLocation.findUnique({
        where: { id: data.locationId },
      });

    if (!location) {
      throw new NotFoundException(
        'Inventory location not found',
      );
    }

    if (!location.isActive) {
      throw new BadRequestException(
        'Inventory location is inactive',
      );
    }

    try {
      return await this.prisma.inventoryStock.create({
        data: {
          batchId: data.batchId,
          locationId: data.locationId,
          usableQuantity: 0,
          quarantinedQuantity: 0,
          damagedQuantity: 0,
        },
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