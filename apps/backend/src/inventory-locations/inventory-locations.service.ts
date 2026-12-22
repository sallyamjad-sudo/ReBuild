import { inventoryLocationScope, locationScopeRelations, stockLocationFilters } from './inventory-location-scope.js';
import type { Prisma, ProjectStatus } from '../generated/prisma/client.js';
import { assertLocationAcceptsActivity, assertProjectOperation, assertProjectOperations, ownerProjectId, serializable } from '../projects/project-policy.js';
import { ProjectClosureService } from '../projects/project-closure.service.js';

import {
  BadRequestException,
  ConflictException,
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
    private readonly closure: ProjectClosureService,
  ) {}

  private requireUser(userId?: string): string {
    if (!userId) {
      throw new UnauthorizedException(
        'Authentication required',
      );
    }

    return userId;
  }

  async loadLocation(id: string, db: Prisma.TransactionClient = this.prisma) {
    return db.inventoryLocation.findUnique({
      where: { id },
      include: locationScopeRelations,
    });
  }

  private async authorize(
    userId: string,
    permissionCode: string,
    location: LocationWithRelations,
    tx?: Prisma.TransactionClient,
  ) {
    await this.authorization.assertPermission(
      userId,
      permissionCode,
      inventoryLocationScope(location),
      ...(tx ? [tx] as const : []),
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

    const companyId = data.companyId;
    return serializable(this.prisma, async (tx) => {
      const company = await tx.company.findUnique({
        where: { id: companyId },
      });

      if (!company) {
        throw new NotFoundException(
          'Company not found',
        );
      }

      let projectStatus: ProjectStatus | undefined;
      let parentActive = false;
      let scope: PermissionScope = {
        companyId: companyId,
      };

      if (data.siteId) {
        const site = await tx.site.findUnique({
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
          site.project.companyId !== companyId
        ) {
          throw new BadRequestException(
            'Site belongs to a different company',
          );
        }

        parentActive = site.status === 'ACTIVE';
        projectStatus = site.project.status;
        scope = {
          companyId: companyId,
          projectId: site.projectId,
          siteId: data.siteId,
        };
      }

      if (data.warehouseId) {
        const warehouse =
          await tx.warehouse.findUnique({
            where: { id: data.warehouseId }, include: { project: true },
          });

        if (!warehouse) {
          throw new NotFoundException(
            'Warehouse not found',
          );
        }

        if (
          warehouse.companyId !== companyId
        ) {
          throw new BadRequestException(
            'Warehouse belongs to a different company',
          );
        }

        if (warehouse.warehouseType === 'CENTRAL' ? warehouse.projectId !== null
          : !warehouse.project || warehouse.project.companyId !== warehouse.companyId) {
          throw new BadRequestException('Invalid warehouse scope');
        }
        parentActive = warehouse.isActive;
        projectStatus = warehouse.project?.status;
        scope = { companyId, ...(warehouse.projectId ? { projectId: warehouse.projectId } : {}) };
      }

      await this.authorization.assertPermission(
        authenticatedUser,
        'inventory_location.create',
        scope,
        tx,
      );
      if (!parentActive) throw new ConflictException('The inventory location parent is inactive');
      if (projectStatus) assertProjectOperation({ status: projectStatus }, 'configure');

      try {
        return await tx.inventoryLocation.create({
          data: {
            companyId: companyId,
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
    });
  }

  async findAll(
    companyId?: string,
    userId?: string,
  ) {
    const authenticatedUser = this.requireUser(userId);

    return serializable(this.prisma, async (tx) => {
      const scopes = stockLocationFilters(await this.authorization.grants(authenticatedUser, ['inventory_location.read'], tx, companyId));
      if (!scopes.length) return [];
      return tx.inventoryLocation.findMany({
        where: { OR: scopes },
        include: { site: { select: { id: true, projectId: true, name: true, status: true } },
          warehouse: { select: { id: true, projectId: true, name: true, warehouseType: true, isActive: true } } },
        orderBy: { createdAt: 'desc' },
      });
    });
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

    const { site, warehouse, ...record } = location;
    return { ...record, site: site && { id: site.id, projectId: site.projectId, name: site.name, status: site.status },
      warehouse: warehouse && { id: warehouse.id, projectId: warehouse.projectId, name: warehouse.name, warehouseType: warehouse.warehouseType, isActive: warehouse.isActive } };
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

    return serializable(this.prisma, async (tx) => {
      const location = await this.loadLocation(id, tx);

      if (!location) {
        throw new NotFoundException(
          'Inventory location not found',
        );
      }

      await this.authorize(
        authenticatedUser,
        'inventory_location.update',
        location,
        tx,
      );

      await assertProjectOperations(tx, [ownerProjectId(location)], 'configure');
      if (data.isActive) assertLocationAcceptsActivity({ ...location, isActive: true });
      if (!data.isActive && location.isActive) await this.closure.assertLocationCanDeactivate(tx, { id });
      return tx.inventoryLocation.update({
        where: { id },
        data: {
          isActive: data.isActive,
        },
      });
    });
  }

  async remove(
    id: string,
    userId?: string,
  ) {
    const authenticatedUser = this.requireUser(userId);

    return serializable(this.prisma, async (tx) => {
      const location = await this.loadLocation(id, tx);

      if (!location) {
        throw new NotFoundException(
          'Inventory location not found',
        );
      }

      await this.authorize(
        authenticatedUser,
        'inventory_location.delete',
        location,
        tx,
      );

      await assertProjectOperations(tx, [ownerProjectId(location)], 'configure');
      await this.closure.assertLocationCanDeactivate(tx, { id });
      return tx.inventoryLocation.update({ where: { id }, data: { isActive: false } });
    });
  }
}
