import { inventoryLocationScope, locationScopeRelations } from '../inventory-locations/inventory-location-scope.js';
import { assertLocationAcceptsActivity, assertProjectOperation, assertProjectOperations, ownerProjectId, databaseCode } from '../projects/project-policy.js';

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
} from '../auth/authorization.service.js';

type CreateAllocationDto = {
  inventoryStockId?: string;
  projectId?: string;
  quantity?: string | number;
};

type UpdateAllocationDto = {
  quantity?: string | number;
};

type AllocationAccess = {
  project: {
    id: string;
    companyId: string;
  };
  inventoryStock: {
    location: Parameters<typeof inventoryLocationScope>[0];
  };
};

const allocationRelations = {
  project: true,
  inventoryStock: {
    include: {
      location: {
        include: locationScopeRelations,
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

  private parseQuantity(value: unknown, allowZero = false): Prisma.Decimal {
    const text = typeof value === 'string' || typeof value === 'number' ? String(value) : '';

    if (!/^\d{1,15}(\.\d{1,3})?$/.test(text)) {
      throw new BadRequestException(
        'Quantity must be positive with up to 3 decimal places',
      );
    }

    const quantity = new Prisma.Decimal(text);

    if (!allowZero && quantity.lte(0)) {
      throw new BadRequestException(
        'Quantity must be greater than zero',
      );
    }

    return quantity;
  }

  private async authorizeAllocation(
    userId: string,
    permissionCode: string,
    allocation: AllocationAccess,
    tx?: Prisma.TransactionClient,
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
      ...(tx ? [tx] as const : []),
    );

    // User must also have access to stock location.
    await this.authorization.assertPermission(
      userId,
      permissionCode,
      inventoryLocationScope(location),
      ...(tx ? [tx] as const : []),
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
          databaseCode(error, 'P2034')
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
          include: locationScopeRelations,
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
        tx,
      );

      assertProjectOperation(project, 'initiate');
      assertLocationAcceptsActivity(stock.location);
      const sourceProject = ownerProjectId(stock.location);
      if (sourceProject && sourceProject !== project.id) await assertProjectOperations(tx, [sourceProject], 'initiate');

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
          quantity: { gt: 0 },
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
          location: _location,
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
      location: _location,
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
      true,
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
        tx,
      );

      const operation = quantity.gt(allocation.quantity) ? 'initiate' : 'settle';
      assertProjectOperation(allocation.project, operation);
      const location = allocation.inventoryStock.location;
      const sourceProject = ownerProjectId(location);
      if (sourceProject && sourceProject !== allocation.projectId) await assertProjectOperations(tx, [sourceProject], operation);
      if (operation === 'initiate') {
        assertLocationAcceptsActivity(location);
        await this.checkAvailableQuantity(tx, allocation.inventoryStockId, quantity, allocation.id);
      }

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

      // Retain the allocation record for history and release its balance.
      await this.authorizeAllocation(
        authenticatedUserId,
        'project_allocation.delete',
        allocation,
        tx,
      );
      assertProjectOperation(allocation.project, 'settle');
      const sourceProject = ownerProjectId(allocation.inventoryStock.location);
      if (sourceProject && sourceProject !== allocation.projectId) await assertProjectOperations(tx, [sourceProject], 'settle');

      const reservationCount =
        await tx.reservation.count({
          where: {
            projectAllocationId: id,
            status: 'ACTIVE',
          },
        });

      if (reservationCount > 0) {
        throw new ConflictException(
          'Release active reservations before releasing the allocation',
        );
      }

      return tx.projectAllocation.update({
        where: { id },
        data: { quantity: new Prisma.Decimal(0) },
      });
    });
  }
}
