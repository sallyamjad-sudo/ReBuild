
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service.js';
import {
  AuthorizationService,
  type PermissionScope,
} from '../auth/authorization.service.js';

type CreateLocationDto = {
  companyId?: string;
  siteId?: string;
  warehouseId?: string;
};

type UpdateLocationDto = {
  isActive?: boolean;
};

type LocationWithRelations = NonNullable<
  Awaited<
    ReturnType<
      InventoryLocationsService['loadLocation']
    >
  >
>;

@Injectable()
export class InventoryLocationsService {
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

  async loadLocation(id: string) {
    return this.prisma.inventoryLocation.findUnique({
      where: { id },
      include: {
        site: {
          include: {
            project: true,
          },
        },
        warehouse: true,
      },
    });
  }

  private getScope(
    location: LocationWithRelations,
  ): PermissionScope {
    if (location.site) {
      if (
        !location.site.project ||
        location.site.project.companyId !==
          location.companyId
      ) {
        throw new ForbiddenException(
          'Invalid inventory location company scope',
        );
      }

      return {
        companyId: location.companyId,
        projectId: location.site.projectId,
        siteId: location.siteId ?? undefined,
      };
    }

    if (location.warehouse) {
      if (
        location.warehouse.companyId !==
        location.companyId
      ) {
        throw new ForbiddenException(
          'Invalid warehouse company scope',
        );
      }

      return {
        companyId: location.companyId,
      };
    }

    throw new ForbiddenException(
      'Inventory location has no verified scope',
    );
  }

  private async authorize(
    userId: string,
    permissionCode: string,
    location: LocationWithRelations,
  ) {
    await this.authorization.assertPermission(
      userId,
      permissionCode,
      this.getScope(location),
    );
  }

  async create(
    data: CreateLocationDto,
    userId?: string,
  ) {
    const authenticatedUser = this.requireUser(userId);

    if (!data || typeof data.companyId !== 'string') {
      throw new BadRequestException(
        'companyId is required',
      );
    }

    if (!!data.siteId === !!data.warehouseId) {
      throw new BadRequestException(
        'Provide exactly one of siteId or warehouseId',
      );
    }

    const company = await this.prisma.company.findUnique({
      where: { id: data.companyId },
    });

    if (!company) {
      throw new NotFoundException(
        'Company not found',
      );
    }

    let scope: PermissionScope = {
      companyId: data.companyId,
    };

    if (data.siteId) {
      const site = await this.prisma.site.findUnique({
        where: { id: data.siteId },
        include: { project: true },
      });

      if (!site) {
        throw new NotFoundException(
          'Site not found',
        );
      }

      if (
        !site.project ||
        site.project.companyId !== data.companyId
      ) {
        throw new BadRequestException(
          'Site belongs to a different company',
        );
      }

      scope = {
        companyId: data.companyId,
        projectId: site.projectId,
        siteId: data.siteId,
      };
    }

    if (data.warehouseId) {
      const warehouse =
        await this.prisma.warehouse.findUnique({
          where: { id: data.warehouseId },
        });

      if (!warehouse) {
        throw new NotFoundException(
          'Warehouse not found',
        );
      }

      if (
        warehouse.companyId !== data.companyId
      ) {
        throw new BadRequestException(
          'Warehouse belongs to a different company',
        );
      }

      scope = {
        companyId: data.companyId,
      };
    }

    await this.authorization.assertPermission(
      authenticatedUser,
      'inventory_location.create',
      scope,
    );

    try {
      return await this.prisma.inventoryLocation.create({
        data: {
          companyId: data.companyId,
          siteId: data.siteId,
          warehouseId: data.warehouseId,
          isActive: true,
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
          'Inventory location already exists for this site or warehouse',
        );
      }

      throw error;
    }
  }

  async findAll(
    companyId?: string,
    userId?: string,
  ) {
    const authenticatedUser = this.requireUser(userId);

    const memberships =
      await this.prisma.companyMember.findMany({
        where: {
          userId: authenticatedUser,
          status: 'ACTIVE',
          company: {
            status: 'ACTIVE',
          },
        },
        select: {
          companyId: true,
        },
      });

    const allowedCompanyIds =
      memberships.map((member) => member.companyId);

    const companyIds = companyId
      ? allowedCompanyIds.filter(
          (id) => id === companyId,
        )
      : allowedCompanyIds;

    if (companyIds.length === 0) {
      return [];
    }

    const locations =
      await this.prisma.inventoryLocation.findMany({
        where: {
          companyId: {
            in: companyIds,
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
        orderBy: {
          createdAt: 'desc',
        },
      });

    const authorizedLocations = [];

    for (const location of locations) {
      try {
        await this.authorize(
          authenticatedUser,
          'inventory_location.read',
          location,
        );

        authorizedLocations.push(location);
      } catch (error: unknown) {
        if (error instanceof ForbiddenException) {
          continue;
        }

        throw error;
      }
    }

    return authorizedLocations;
  }

  async findOne(
    id: string,
    userId?: string,
  ) {
    const authenticatedUser = this.requireUser(userId);

    const location = await this.loadLocation(id);

    if (!location) {
      throw new NotFoundException(
        'Inventory location not found',
      );
    }

    await this.authorize(
      authenticatedUser,
      'inventory_location.read',
      location,
    );

    return location;
  }

  async update(
    id: string,
    data: UpdateLocationDto,
    userId?: string,
  ) {
    const authenticatedUser = this.requireUser(userId);

    if (
      !data ||
      typeof data.isActive !== 'boolean'
    ) {
      throw new BadRequestException(
        'isActive must be a boolean',
      );
    }

    const location = await this.loadLocation(id);

    if (!location) {
      throw new NotFoundException(
        'Inventory location not found',
      );
    }

    await this.authorize(
      authenticatedUser,
      'inventory_location.update',
      location,
    );

    return this.prisma.inventoryLocation.update({
      where: { id },
      data: {
        isActive: data.isActive,
      },
    });
  }

  async remove(
    id: string,
    userId?: string,
  ) {
    const authenticatedUser = this.requireUser(userId);

    const location = await this.loadLocation(id);

    if (!location) {
      throw new NotFoundException(
        'Inventory location not found',
      );
    }

    await this.authorize(
      authenticatedUser,
      'inventory_location.delete',
      location,
    );

    try {
      return await this.prisma.inventoryLocation.delete({
        where: { id },
      });
    } catch (error: unknown) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'P2003'
      ) {
        throw new ConflictException(
          'Cannot delete inventory location with related records',
        );
      }

      throw error;
    }
  }
}
