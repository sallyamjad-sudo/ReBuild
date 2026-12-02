
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';

import {
  AuthorizationService,
  type PermissionScope,
} from '../auth/authorization.service.js';

type CreateAllocationDto = {
  inventoryStockId?: string;
  projectId?: string;
  quantity?: string | number;
};

type UpdateAllocationDto = {
  quantity?: string | number;
};

type AllocationLocation = {
  companyId: string;
  siteId: string | null;
  warehouseId: string | null;
  isActive: boolean;
  site: {
    projectId: string;
    project: {
      companyId: string;
    };
  } | null;
  warehouse: {
    companyId: string;
  } | null;
};

type AllocationAccess = {
  project: {
    id: string;
    companyId: string;
  };
  inventoryStock: {
    location: AllocationLocation;
  };
};

const allocationRelations = {
  project: true,
  inventoryStock: {
    include: {
      location: {
        include: {
          site: {
            include: {
              project: true,
            },
          },
          warehouse: true,
        },
      },
    },
  },
} as const;

@Injectable()
export class ProjectAllocationsService {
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

  private parseQuantity(value: unknown): Prisma.Decimal {
    const text = String(value ?? '');

    if (!/^\d{1,15}(\.\d{1,3})?$/.test(text)) {
      throw new BadRequestException(
        'Quantity must be positive with up to 3 decimal places',
      );
    }

    const quantity = new Prisma.Decimal(text);

    if (quantity.lte(0)) {
      throw new BadRequestException(
        'Quantity must be greater than zero',
      );
    }

    return quantity;
  }

  private getLocationScope(
    location: AllocationLocation,
  ): PermissionScope {
    if (location.siteId && location.site) {
      if (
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
        siteId: location.siteId,
      };
    }

    if (location.warehouseId && location.warehouse) {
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
      'Inventory location has no valid scope',
    );
  }

  private async authorizeAllocation(
    userId: string,
    permissionCode: string,
    allocation: AllocationAccess,
  ): Promise<void> {
    const project = allocation.project;
    const location =
      allocation.inventoryStock.location;

    if (project.companyId !== location.companyId) {
      throw new ForbiddenException(
        'Project and stock company scope mismatch',
      );
    }

    // User must have access to the target project.
    await this.authorization.assertPermission(
      userId,
      permissionCode,
      {
        companyId: project.companyId,
        projectId: project.id,
      },
    );

    // User must also have access to stock location.
    await this.authorization.assertPermission(
      userId,
      permissionCode,
      this.getLocationScope(location),
    );
  }

  private async runTransaction<T>(
    callback: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.prisma.$transaction(callback, {
          isolationLevel:
            Prisma.TransactionIsolationLevel.Serializable,
        });
      } catch (error: unknown) {
        if (
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === 'P2034'
        ) {
          if (attempt < 2) {
            continue;
          }

          throw new ConflictException(
            'Concurrent allocation update. Please retry',
          );
        }

        throw error;
      }
    }

    throw new ConflictException(
      'Could not process allocation',
    );
  }

  private async validateStockAndProject(
    tx: Prisma.TransactionClient,
    inventoryStockId: string,
    projectId: string,
  ) {
    const stock = await tx.inventoryStock.findUnique({
      where: {
        id: inventoryStockId,
      },
      include: {
        location: {
          include: {
            site: {
              include: {
                project: true,
              },
            },
            warehouse: true,
          },
        },
      },
    });

    if (!stock) {
      throw new NotFoundException(
        'Inventory stock not found',
      );
    }

    if (!stock.location.isActive) {
      throw new BadRequestException(
        'Inventory location is inactive',
      );
    }

    const project = await tx.project.findUnique({
      where: {
        id: projectId,
      },
    });

    if (!project) {
      throw new NotFoundException(
        'Project not found',
      );
    }

    if (project.companyId !== stock.location.companyId) {
      throw new BadRequestException(
        'Project and stock must belong to the same company',
      );
    }

    return {
      stock,
      project,
    };
  }

  private async checkAvailableQuantity(
    tx: Prisma.TransactionClient,
    inventoryStockId: string,
    requestedQuantity: Prisma.Decimal,
    excludeAllocationId?: string,
  ) {
    const stock = await tx.inventoryStock.findUnique({
      where: {
        id: inventoryStockId,
      },
    });

    if (!stock) {
      throw new NotFoundException(
        'Inventory stock not found',
      );
    }

    const allocations =
      await tx.projectAllocation.aggregate({
        where: {
          inventoryStockId,
          ...(excludeAllocationId
            ? {
                id: {
                  not: excludeAllocationId,
                },
              }
            : {}),
        },
        _sum: {
          quantity: true,
        },
      });

    // Reservations without allocations also
    // occupy available stock.
    const unallocatedReservations =
      await tx.reservation.aggregate({
        where: {
          inventoryStockId,
          projectAllocationId: null,
          status: 'ACTIVE',
        },
        _sum: {
          quantity: true,
        },
      });

    const allocated =
      allocations._sum.quantity ??
      new Prisma.Decimal(0);

    const reservedOutsideAllocations =
      unallocatedReservations._sum.quantity ??
      new Prisma.Decimal(0);

    const freeQuantity = stock.usableQuantity
      .minus(allocated)
      .minus(reservedOutsideAllocations);

    if (requestedQuantity.gt(freeQuantity)) {
      throw new ConflictException(
        `Insufficient unallocated stock. Available: ${freeQuantity.toString()}`,
      );
    }
  }

  async create(
    data: CreateAllocationDto,
    userId?: string,
  ) {
    const authenticatedUserId =
      this.requireUser(userId);

    if (
      !data ||
      typeof data.inventoryStockId !== 'string' ||
      typeof data.projectId !== 'string'
    ) {
      throw new BadRequestException(
        'inventoryStockId and projectId are required',
      );
    }

    const quantity = this.parseQuantity(
      data.quantity,
    );

    return this.runTransaction(async (tx) => {
      const { stock, project } =
        await this.validateStockAndProject(
          tx,
          data.inventoryStockId!,
          data.projectId!,
        );

      // Authorization happens before any write.
      await this.authorizeAllocation(
        authenticatedUserId,
        'project_allocation.create',
        {
          project,
          inventoryStock: stock,
        },
      );

      await this.checkAvailableQuantity(
        tx,
        data.inventoryStockId!,
        quantity,
      );

      return tx.projectAllocation.create({
        data: {
          inventoryStockId:
            data.inventoryStockId!,
          projectId: data.projectId!,
          quantity,
        },
      });
    });
  }

  async findAll(
    projectId?: string,
    inventoryStockId?: string,
    userId?: string,
  ) {
    const authenticatedUserId =
      this.requireUser(userId);

    const allocations =
      await this.prisma.projectAllocation.findMany({
        where: {
          ...(projectId
            ? { projectId }
            : {}),
          ...(inventoryStockId
            ? { inventoryStockId }
            : {}),
        },
        include: allocationRelations,
        orderBy: {
          createdAt: 'desc',
        },
      });

    const authorizedAllocations: Array<{
      id: string;
      [key: string]: unknown;
    }> = [];

    for (const allocation of allocations) {
      try {
        await this.authorizeAllocation(
          authenticatedUserId,
          'project_allocation.read',
          allocation,
        );

        // Remove the internal location join
        // while preserving the API response.
        const {
          location,
          ...inventoryStockData
        } = allocation.inventoryStock;

        authorizedAllocations.push({
          ...allocation,
          inventoryStock: inventoryStockData,
        });
      } catch (error) {
        if (error instanceof ForbiddenException) {
          continue;
        }

        throw error;
      }
    }

    return authorizedAllocations;
  }

  async findOne(
    id: string,
    userId?: string,
  ) {
    const authenticatedUserId =
      this.requireUser(userId);

    const allocation =
      await this.prisma.projectAllocation.findUnique({
        where: { id },
        include: allocationRelations,
      });

    if (!allocation) {
      throw new NotFoundException(
        'Project allocation not found',
      );
    }

    await this.authorizeAllocation(
      authenticatedUserId,
      'project_allocation.read',
      allocation,
    );

    const {
      location,
      ...inventoryStockData
    } = allocation.inventoryStock;

    return {
      ...allocation,
      inventoryStock: inventoryStockData,
    };
  }

  async update(
    id: string,
    data: UpdateAllocationDto,
    userId?: string,
  ) {
    const authenticatedUserId =
      this.requireUser(userId);

    const quantity = this.parseQuantity(
      data?.quantity,
    );

    return this.runTransaction(async (tx) => {
      const allocation =
        await tx.projectAllocation.findUnique({
          where: { id },
          include: allocationRelations,
        });

      if (!allocation) {
        throw new NotFoundException(
          'Project allocation not found',
        );
      }

      // Permission must be checked before
      // changing allocated quantities.
      await this.authorizeAllocation(
        authenticatedUserId,
        'project_allocation.update',
        allocation,
      );

      await this.checkAvailableQuantity(
        tx,
        allocation.inventoryStockId,
        quantity,
        allocation.id,
      );

      const reservations =
        await tx.reservation.aggregate({
          where: {
            projectAllocationId: id,
            status: 'ACTIVE',
          },
          _sum: {
            quantity: true,
          },
        });

      const reservedQuantity =
        reservations._sum.quantity ??
        new Prisma.Decimal(0);

      if (quantity.lt(reservedQuantity)) {
        throw new ConflictException(
          'Allocation cannot be smaller than its active reservations',
        );
      }

      return tx.projectAllocation.update({
        where: { id },
        data: { quantity },
      });
    });
  }

  async remove(
    id: string,
    userId?: string,
  ) {
    const authenticatedUserId =
      this.requireUser(userId);

    return this.runTransaction(async (tx) => {
      const allocation =
        await tx.projectAllocation.findUnique({
          where: { id },
          include: allocationRelations,
        });

      if (!allocation) {
        throw new NotFoundException(
          'Project allocation not found',
        );
      }

      // Reject unauthorized deletion before
      // checking or deleting reservation records.
      await this.authorizeAllocation(
        authenticatedUserId,
        'project_allocation.delete',
        allocation,
      );

      const reservationCount =
        await tx.reservation.count({
          where: {
            projectAllocationId: id,
          },
        });

      if (reservationCount > 0) {
        throw new ConflictException(
          'Cannot delete allocation with reservation history',
        );
      }

      return tx.projectAllocation.delete({
        where: { id },
      });
    });
  }
}
