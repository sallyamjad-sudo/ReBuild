import { inventoryLocationScope, locationScopeRelations } from '../inventory-locations/inventory-location-scope.js';
import { assertLocationAcceptsActivity, assertProjectOperations, ownerProjectId, databaseCode } from '../projects/project-policy.js';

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

type CreateMovementDto = {
  inventoryStockId?: string;
  movementType?: 'RECEIPT' | 'ISSUE';
  quantity?: string | number;
};

type MovementLocation = Parameters<typeof inventoryLocationScope>[0];

@Injectable()
export class StockMovementsService {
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

  private async authorizeLocation(
    userId: string,
    permissionCode: string,
    location: MovementLocation,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    const scope = inventoryLocationScope(location);

    await this.authorization.assertPermission(
      userId,
      permissionCode,
      scope,
      ...(tx ? [tx] as const : []),
    );
  }

  private async authorizeMovement(
    userId: string,
    movement: {
      sourceLocation: MovementLocation | null;
      destinationLocation: MovementLocation | null;
    },
  ): Promise<void> {
    const locations = [
      movement.sourceLocation,
      movement.destinationLocation,
    ].filter(
      (location): location is MovementLocation =>
        location !== null,
    );

    if (locations.length === 0) {
      throw new ForbiddenException(
        'Stock movement has no authorized location',
      );
    }

    for (const location of locations) {
      await this.authorizeLocation(
        userId,
        'stock_movement.read',
        location,
      );
    }
  }

  async create(
    data: CreateMovementDto,
    userId?: string,
  ) {
    const authenticatedUserId =
      this.requireUser(userId);

    if (!data || typeof data !== 'object') {
      throw new BadRequestException(
        'Request body is required',
      );
    }

    if (
      data.movementType !== 'RECEIPT' &&
      data.movementType !== 'ISSUE'
    ) {
      throw new BadRequestException(
        'Only RECEIPT and ISSUE are currently supported',
      );
    }

    if (
      typeof data.inventoryStockId !== 'string' ||
      !data.inventoryStockId
    ) {
      throw new BadRequestException(
        'inventoryStockId is required',
      );
    }

    const quantityText = String(
      data.quantity ?? '',
    );

    if (
      !/^\d+(\.\d{1,3})?$/.test(quantityText) ||
      quantityText.length > 20
    ) {
      throw new BadRequestException(
        'Quantity must be a positive number with up to 3 decimal places',
      );
    }

    const quantity = new Prisma.Decimal(
      quantityText,
    );

    if (quantity.lte(0)) {
      throw new BadRequestException(
        'Quantity must be greater than zero',
      );
    }

    // Retry serializable transaction conflicts.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            const stock =
              await tx.inventoryStock.findUnique({
                where: {
                  id: data.inventoryStockId!,
                },
                include: {
                  location: {
                    include: locationScopeRelations,
                  },
                  batch: {
                    include: {
                      material: true,
                      supplier: { select: { companyId: true, status: true } },
                    },
                  },
                },
              });

            if (!stock) {
              throw new NotFoundException(
                'Inventory stock not found',
              );
            }

            // Authorization must happen before
            // changing quantities or creating movement.
            await this.authorizeLocation(
              authenticatedUserId,
              'stock_movement.create',
              stock.location,
              tx,
            );

            if (
              !stock.location.isActive ||
              !stock.batch.material.isActive
            ) {
              throw new BadRequestException(
                'Inventory location or material is inactive',
              );
            }

            const receipt = data.movementType === 'RECEIPT';
            await assertProjectOperations(tx, [ownerProjectId(stock.location)], 'initiate');
            assertLocationAcceptsActivity(stock.location);
            if (receipt) {
              if (stock.batch.supplier && (stock.batch.supplier.companyId !== stock.location.companyId || stock.batch.supplier.status !== 'ACTIVE')) {
                throw new BadRequestException('The batch supplier is unavailable for this company');
              }
              await tx.inventoryStock.update({
                where: {
                  id: stock.id,
                },
                data: {
                  usableQuantity: {
                    increment: quantity,
                  },
                },
              });

              return tx.stockMovement.create({
                data: {
                  batchId: stock.batchId,
                  destinationLocationId:
                    stock.locationId,
                  performedById:
                    authenticatedUserId,
                  quantity,
                  movementType: 'RECEIPT',
                },
              });
            }

            // Reserved or allocated stock must
            // use its dedicated fulfillment flow.
            const [
              reservationCount,
              allocationCount,
            ] = await Promise.all([
              tx.reservation.count({
                where: {
                  inventoryStockId: stock.id,
                  status: 'ACTIVE',
                },
              }),
              tx.projectAllocation.count({
                where: {
                  inventoryStockId: stock.id, quantity: { gt: 0 },
                },
              }),
            ]);

            if (
              reservationCount > 0 ||
              allocationCount > 0
            ) {
              throw new ConflictException(
                'Stock has reservations or allocations; use the dedicated fulfillment workflow',
              );
            }

            const result =
              await tx.inventoryStock.updateMany({
                where: {
                  id: stock.id,
                  usableQuantity: {
                    gte: quantity,
                  },
                },
                data: {
                  usableQuantity: {
                    decrement: quantity,
                  },
                },
              });

            if (result.count !== 1) {
              throw new ConflictException(
                'Insufficient usable stock quantity',
              );
            }

            return tx.stockMovement.create({
              data: {
                batchId: stock.batchId,
                sourceLocationId:
                  stock.locationId,
                performedById:
                  authenticatedUserId,
                quantity,
                movementType: 'ISSUE',
              },
            });
          },
          {
            isolationLevel:
              Prisma.TransactionIsolationLevel
                .Serializable,
          },
        );
      } catch (error: unknown) {
        if (
          databaseCode(error, 'P2034')
        ) {
          if (attempt < 2) {
            continue;
          }

          throw new ConflictException(
            'Concurrent stock update. Please retry',
          );
        }

        throw error;
      }
    }

    throw new ConflictException(
      'Could not process stock movement',
    );
  }

  async findAll(
    batchId?: string,
    userId?: string,
  ) {
    const authenticatedUserId =
      this.requireUser(userId);

    const movements =
      await this.prisma.stockMovement.findMany({
        where: batchId
          ? { batchId }
          : undefined,
        include: {
          sourceLocation: {
            include: locationScopeRelations,
          },
          destinationLocation: {
            include: locationScopeRelations,
          },
        },
        orderBy: {
          createdAt: 'desc',
        },
      });

    const authorizedMovements = [];

    for (const movement of movements) {
      try {
        await this.authorizeMovement(
          authenticatedUserId,
          movement,
        );

        const {
          sourceLocation,
          destinationLocation,
          ...movementData
        } = movement;

        authorizedMovements.push(
          movementData,
        );
      } catch (error) {
        if (error instanceof ForbiddenException) {
          continue;
        }

        throw error;
      }
    }

    return authorizedMovements;
  }

  async findOne(
    id: string,
    userId?: string,
  ) {
    const authenticatedUserId =
      this.requireUser(userId);

    const movement =
      await this.prisma.stockMovement.findUnique({
        where: { id },
        include: {
          sourceLocation: {
            include: locationScopeRelations,
          },
          destinationLocation: {
            include: locationScopeRelations,
          },
        },
      });

    if (!movement) {
      throw new NotFoundException(
        'Stock movement not found',
      );
    }

    await this.authorizeMovement(
      authenticatedUserId,
      movement,
    );

    const {
      sourceLocation,
      destinationLocation,
      ...movementData
    } = movement;

    return movementData;
  }
}
