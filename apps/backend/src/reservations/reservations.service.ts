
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

type CreateReservationDto = {
  requestItemId?: string;
  inventoryStockId?: string;
  projectAllocationId?: string | null;
  quantity?: string | number;
  expiresAt?: string | null;
};

type CloseReservationDto = {
  status?: 'RELEASED' | 'CANCELLED';
};

type ReservationLocation = {
  companyId: string;
  siteId: string | null;
  warehouseId: string | null;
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

type ReservationAccess = {
  requestItem: {
    request: {
      companyId: string;
      projectId: string;
    };
  };
  inventoryStock: {
    location: ReservationLocation;
  };
};

const reservationRelations = {
  requestItem: {
    include: {
      request: true,
    },
  },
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
  projectAllocation: true,
} as const;

@Injectable()
export class ReservationsService {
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

  private validateId(value: unknown, field: string): string {
    if (
      typeof value !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        value,
      )
    ) {
      throw new BadRequestException(
        `${field} must be a valid UUID`,
      );
    }

    return value;
  }

  private parseQuantity(value: unknown): Prisma.Decimal {
    const text = String(value ?? '');

    if (!/^\d{1,15}(\.\d{1,3})?$/.test(text)) {
      throw new BadRequestException(
        'Quantity must have up to 15 integer digits and 3 decimal places',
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

  private parseExpiry(value: unknown): Date | null {
    if (value === undefined || value === null) {
      return null;
    }

    if (
      typeof value !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
        value,
      )
    ) {
      throw new BadRequestException(
        'expiresAt must be an ISO date with timezone',
      );
    }

    const expiry = new Date(value);

    if (
      Number.isNaN(expiry.getTime()) ||
      expiry.getTime() <= Date.now()
    ) {
      throw new BadRequestException(
        'expiresAt must be a valid future date',
      );
    }

    return expiry;
  }

  private getLocationScope(
    location: ReservationLocation,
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

  private async authorizeAccess(
    userId: string,
    permissionCode: string,
    reservation: ReservationAccess,
  ): Promise<void> {
    const request = reservation.requestItem.request;
    const stockLocation =
      reservation.inventoryStock.location;

    if (request.companyId !== stockLocation.companyId) {
      throw new ForbiddenException(
        'Reservation company scope mismatch',
      );
    }

    // The requesting project must be authorized.
    await this.authorization.assertPermission(
      userId,
      permissionCode,
      {
        companyId: request.companyId,
        projectId: request.projectId,
      },
    );

    // The stock location must also be authorized.
    await this.authorization.assertPermission(
      userId,
      permissionCode,
      this.getLocationScope(stockLocation),
    );
  }

  private async transaction<T>(
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.prisma.$transaction(work, {
          isolationLevel:
            Prisma.TransactionIsolationLevel.Serializable,
        });
      } catch (error: unknown) {
        if (
          error !== null &&
          typeof error === 'object' &&
          'code' in error &&
          error.code === 'P2034'
        ) {
          if (attempt < 2) continue;

          throw new ConflictException(
            'Concurrent reservation update. Please retry',
          );
        }

        throw error;
      }
    }

    throw new ConflictException(
      'Could not process reservation',
    );
  }

  async create(
    body: CreateReservationDto,
    userId?: string,
  ) {
    const authenticatedUserId = this.requireUser(userId);

    if (!body || typeof body !== 'object') {
      throw new BadRequestException(
        'Request body is required',
      );
    }

    const requestItemId = this.validateId(
      body.requestItemId,
      'requestItemId',
    );

    const inventoryStockId = this.validateId(
      body.inventoryStockId,
      'inventoryStockId',
    );

    const projectAllocationId =
      body.projectAllocationId == null
        ? null
        : this.validateId(
            body.projectAllocationId,
            'projectAllocationId',
          );

    const quantity = this.parseQuantity(body.quantity);
    const expiresAt = this.parseExpiry(body.expiresAt);

    return this.transaction(async (tx) => {
      const [item, stock, user] = await Promise.all([
        tx.materialRequestItem.findUnique({
          where: { id: requestItemId },
          include: {
            request: true,
            material: true,
          },
        }),

        tx.inventoryStock.findUnique({
          where: { id: inventoryStockId },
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
            batch: {
              include: {
                material: true,
              },
            },
          },
        }),

        tx.user.findUnique({
          where: { id: authenticatedUserId },
        }),
      ]);

      if (!item) {
        throw new NotFoundException(
          'Material request item not found',
        );
      }

      if (!stock) {
        throw new NotFoundException(
          'Inventory stock not found',
        );
      }

      if (!user || user.status !== 'ACTIVE') {
        throw new ForbiddenException(
          'Active user required',
        );
      }

      // Check permissions BEFORE changing reservation data.
      await this.authorizeAccess(
        authenticatedUserId,
        'reservation.create',
        {
          requestItem: item,
          inventoryStock: stock,
        },
      );

      if (
        item.request.status !== 'SUBMITTED' &&
        item.request.status !== 'PARTIALLY_FULFILLED'
      ) {
        throw new ConflictException(
          'Material request must be submitted before reservation',
        );
      }

      if (
        !item.material.isActive ||
        !stock.batch.material.isActive
      ) {
        throw new BadRequestException(
          'Material is inactive',
        );
      }

      if (
        item.materialId !== stock.batch.materialId
      ) {
        throw new BadRequestException(
          'Requested material does not match inventory material',
        );
      }

      if (item.unit !== item.material.baseUnit) {
        throw new BadRequestException(
          'Request unit must match the material base unit',
        );
      }

      if (!stock.location.isActive) {
        throw new BadRequestException(
          'Inventory location is inactive',
        );
      }

      const project = await tx.project.findUnique({
        where: {
          id: item.request.projectId,
        },
      });

      if (
        !project ||
        project.companyId !== item.request.companyId
      ) {
        throw new BadRequestException(
          'Request project is invalid for this company',
        );
      }

      const existingForItem =
        await tx.reservation.findMany({
          where: {
            requestItemId,
            status: {
              in: ['ACTIVE', 'CONSUMED'],
            },
          },
          include: {
            inventoryStock: true,
          },
        });

      const alreadyRequested =
        existingForItem.reduce(
          (total, reservation) =>
            total.plus(reservation.quantity),
          new Prisma.Decimal(0),
        );

      if (
        alreadyRequested
          .plus(quantity)
          .gt(item.requestedQuantity)
      ) {
        throw new ConflictException(
          'Reservation exceeds remaining requested quantity',
        );
      }

      if (item.singleBatchOnly) {
        const otherBatch = existingForItem.some(
          (reservation) =>
            reservation.inventoryStock.batchId !==
            stock.batchId,
        );

        if (otherBatch) {
          throw new ConflictException(
            'This request item must use a single material batch',
          );
        }
      }

      const totalAllocations =
        await tx.projectAllocation.aggregate({
          where: { inventoryStockId },
          _sum: { quantity: true },
        });

      const totalAllocated =
        totalAllocations._sum.quantity ??
        new Prisma.Decimal(0);

      const unallocatedReservations =
        await tx.reservation.aggregate({
          where: {
            inventoryStockId,
            projectAllocationId: null,
            status: 'ACTIVE',
          },
          _sum: { quantity: true },
        });

      const reservedWithoutAllocation =
        unallocatedReservations._sum.quantity ??
        new Prisma.Decimal(0);

      if (projectAllocationId) {
        const allocation =
          await tx.projectAllocation.findUnique({
            where: {
              id: projectAllocationId,
            },
          });

        if (!allocation) {
          throw new NotFoundException(
            'Project allocation not found',
          );
        }

        if (
          allocation.inventoryStockId !== inventoryStockId ||
          allocation.projectId !==
            item.request.projectId
        ) {
          throw new BadRequestException(
            'Allocation does not match the request project and stock',
          );
        }

        const allocatedReservations =
          await tx.reservation.aggregate({
            where: {
              projectAllocationId,
              status: 'ACTIVE',
            },
            _sum: { quantity: true },
          });

        const usedAllocation =
          allocatedReservations._sum.quantity ??
          new Prisma.Decimal(0);

        if (
          usedAllocation
            .plus(quantity)
            .gt(allocation.quantity)
        ) {
          throw new ConflictException(
            'Insufficient available project allocation',
          );
        }
      } else {
        const availableUnallocated =
          stock.usableQuantity
            .minus(totalAllocated)
            .minus(reservedWithoutAllocation);

        if (quantity.gt(availableUnallocated)) {
          throw new ConflictException(
            `Insufficient unallocated stock. Available: ${availableUnallocated.toString()}`,
          );
        }
      }

      const activeReservations =
        await tx.reservation.aggregate({
          where: {
            inventoryStockId,
            status: 'ACTIVE',
          },
          _sum: { quantity: true },
        });

      const activeQuantity =
        activeReservations._sum.quantity ??
        new Prisma.Decimal(0);

      if (
        activeQuantity
          .plus(quantity)
          .gt(stock.usableQuantity)
      ) {
        throw new ConflictException(
          'Insufficient usable stock for reservation',
        );
      }

      return tx.reservation.create({
        data: {
          requestItemId,
          inventoryStockId,
          projectAllocationId,
          reservedById: authenticatedUserId,
          quantity,
          status: 'ACTIVE',
          reservedAt: new Date(),
          expiresAt,
        },
      });
    });
  }

  async findAll(
    requestItemId?: string,
    inventoryStockId?: string,
    status?: string,
    userId?: string,
  ) {
    const authenticatedUserId = this.requireUser(userId);

    const validStatuses = [
      'ACTIVE',
      'RELEASED',
      'CONSUMED',
      'EXPIRED',
      'CANCELLED',
    ] as const;

    if (
      status &&
      !validStatuses.some(
        (value) => value === status,
      )
    ) {
      throw new BadRequestException(
        'Invalid reservation status',
      );
    }

    const reservations =
      await this.prisma.reservation.findMany({
        where: {
          ...(requestItemId
            ? {
                requestItemId: this.validateId(
                  requestItemId,
                  'requestItemId',
                ),
              }
            : {}),
          ...(inventoryStockId
            ? {
                inventoryStockId: this.validateId(
                  inventoryStockId,
                  'inventoryStockId',
                ),
              }
            : {}),
          ...(status
            ? {
                status:
                  status as (typeof validStatuses)[number],
              }
            : {}),
        },
        include: reservationRelations,
        orderBy: {
          createdAt: 'desc',
        },
      });

    const authorizedReservations:
      Array<{
        id: string;
        [key: string]: unknown;
      }> = [];

    for (const reservation of reservations) {
      try {
        await this.authorizeAccess(
          authenticatedUserId,
          'reservation.read',
          reservation,
        );

        // Keep the original response relations,
        // but remove internal authorization joins.
        const {
          request,
          ...requestItemData
        } = reservation.requestItem;

        const {
          location,
          ...inventoryStockData
        } = reservation.inventoryStock;

        authorizedReservations.push({
          ...reservation,
          requestItem: requestItemData,
          inventoryStock: inventoryStockData,
        });
      } catch (error) {
        if (error instanceof ForbiddenException) {
          continue;
        }

        throw error;
      }
    }

    return authorizedReservations;
  }

  async findOne(
    id: string,
    userId?: string,
  ) {
    const authenticatedUserId = this.requireUser(userId);

    const reservation =
      await this.prisma.reservation.findUnique({
        where: {
          id: this.validateId(id, 'id'),
        },
        include: reservationRelations,
      });

    if (!reservation) {
      throw new NotFoundException(
        'Reservation not found',
      );
    }

    await this.authorizeAccess(
      authenticatedUserId,
      'reservation.read',
      reservation,
    );

    const {
      request,
      ...requestItemData
    } = reservation.requestItem;

    const {
      location,
      ...inventoryStockData
    } = reservation.inventoryStock;

    return {
      ...reservation,
      requestItem: requestItemData,
      inventoryStock: inventoryStockData,
    };
  }

  async close(
    id: string,
    body: CloseReservationDto,
    userId?: string,
  ) {
    const authenticatedUserId = this.requireUser(userId);
    const reservationId = this.validateId(id, 'id');

    if (
      body?.status !== 'RELEASED' &&
      body?.status !== 'CANCELLED'
    ) {
      throw new BadRequestException(
        'Status must be RELEASED or CANCELLED',
      );
    }

    return this.transaction(async (tx) => {
      const reservation =
        await tx.reservation.findUnique({
          where: {
            id: reservationId,
          },
          include: reservationRelations,
        });

      if (!reservation) {
        throw new NotFoundException(
          'Reservation not found',
        );
      }

      await this.authorizeAccess(
        authenticatedUserId,
        'reservation.close',
        reservation,
      );

      const result = await tx.reservation.updateMany({
        where: {
          id: reservationId,
          status: 'ACTIVE',
        },
        data: {
          status: body.status,
          releasedAt: new Date(),
        },
      });

      if (result.count !== 1) {
        throw new ConflictException(
          'Only active reservations can be released or cancelled',
        );
      }

      return tx.reservation.findUniqueOrThrow({
        where: {
          id: reservationId,
        },
      });
    });
  }
}
