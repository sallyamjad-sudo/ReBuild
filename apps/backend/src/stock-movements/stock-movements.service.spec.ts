
import {
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { vi } from 'vitest';

import { PrismaService } from '../prisma/prisma.service.js';
import { AuthorizationService } from '../auth/authorization.service.js';
import { StockMovementsService } from './stock-movements.service.js';

describe('StockMovementsService', () => {
  let service: StockMovementsService;

  const userId = 'user-123';
  const stockId = 'stock-123';

  const location = {
    id: 'location-123',
    companyId: 'company-123',
    siteId: 'site-123',
    warehouseId: null,
    isActive: true,
    site: {
      status: 'ACTIVE',
      projectId: 'project-123',
      project: {
        companyId: 'company-123',
      },
    },
    warehouse: null,
  };

  const scope = {
    companyId: 'company-123',
    projectId: 'project-123',
    siteId: 'site-123',
  };

  const movement = {
    id: 'movement-123',
    batchId: 'batch-123',
    sourceLocationId: 'location-123',
    destinationLocationId: null,
    performedById: userId,
    movementType: 'ISSUE',
    quantity: '2',
    sourceLocation: location,
    destinationLocation: null,
  };

  const prismaMock = {
    stockMovement: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
    },
    $transaction: vi.fn(),
  };

  const authorizationMock = {
    assertPermission: vi.fn(),
  };

  beforeEach(async () => {
    vi.clearAllMocks();

    authorizationMock.assertPermission.mockResolvedValue(
      undefined,
    );

    const module: TestingModule =
      await Test.createTestingModule({
        providers: [
          StockMovementsService,
          {
            provide: PrismaService,
            useValue: prismaMock,
          },
          {
            provide: AuthorizationService,
            useValue: authorizationMock,
          },
        ],
      }).compile();

    service = module.get<StockMovementsService>(
      StockMovementsService,
    );
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('rejects reading without authentication', async () => {
    await expect(
      service.findOne('movement-123'),
    ).rejects.toThrow(UnauthorizedException);

    expect(
      prismaMock.stockMovement.findUnique,
    ).not.toHaveBeenCalled();
  });

  it('allows reading a movement in an authorized project', async () => {
    prismaMock.stockMovement.findUnique.mockResolvedValue(
      movement,
    );

    const result = await service.findOne(
      'movement-123',
      userId,
    );

    expect(
      authorizationMock.assertPermission,
    ).toHaveBeenCalledWith(
      userId,
      'stock_movement.read',
      scope,
    );

    expect(result.id).toBe('movement-123');
    expect(result).not.toHaveProperty(
      'sourceLocation',
    );
    expect(result).not.toHaveProperty(
      'destinationLocation',
    );
  });

  it('rejects reading a movement without project permission', async () => {
    prismaMock.stockMovement.findUnique.mockResolvedValue(
      movement,
    );

    authorizationMock.assertPermission.mockRejectedValue(
      new ForbiddenException(
        'Insufficient permissions',
      ),
    );

    await expect(
      service.findOne('movement-123', userId),
    ).rejects.toThrow(ForbiddenException);
  });

  it('filters unauthorized movements from the list', async () => {
    const otherLocation = {
      ...location,
      siteId: 'other-site',
      site: {
        projectId: 'other-project',
        project: {
          companyId: 'company-123',
        },
      },
    };

    prismaMock.stockMovement.findMany.mockResolvedValue([
      movement,
      {
        ...movement,
        id: 'movement-denied',
        sourceLocation: otherLocation,
      },
    ]);

    authorizationMock.assertPermission.mockImplementation(
      async (
        _userId: string,
        _permission: string,
        requestedScope: {
          projectId?: string;
        },
      ) => {
        if (
          requestedScope.projectId ===
          'other-project'
        ) {
          throw new ForbiddenException(
            'Insufficient permissions',
          );
        }
      },
    );

    const result = await service.findAll(
      undefined,
      userId,
    );

    expect(result).toHaveLength(1);
    expect(result[0].id).toBe(
      'movement-123',
    );
  });

  it('rejects creating a movement without authentication', async () => {
    await expect(
      service.create({
        inventoryStockId: stockId,
        movementType: 'RECEIPT',
        quantity: '5',
      }),
    ).rejects.toThrow(UnauthorizedException);

    expect(
      prismaMock.$transaction,
    ).not.toHaveBeenCalled();
  });

  it('uses the authenticated user as performedById', async () => {
    const tx = {
      project: { findMany: vi.fn().mockResolvedValue([{ status: 'ACTIVE' }]) },
      inventoryStock: {
        findUnique: vi.fn().mockResolvedValue({
          id: stockId,
          batchId: 'batch-123',
          locationId: location.id,
          location,
          batch: {
            material: {
              isActive: true,
            },
          },
        }),
        update: vi.fn().mockResolvedValue({}),
      },
      stockMovement: {
        create: vi.fn().mockResolvedValue({
          id: 'new-movement',
          performedById: userId,
        }),
      },
    };

    prismaMock.$transaction.mockImplementation(
      async (
        callback: (
          transaction: typeof tx,
        ) => Promise<unknown>,
      ) => callback(tx),
    );

    await service.create(
      {
        inventoryStockId: stockId,
        movementType: 'RECEIPT',
        quantity: '5',
      },
      userId,
    );

    expect(
      authorizationMock.assertPermission,
    ).toHaveBeenCalledWith(
      userId,
      'stock_movement.create',
      scope,
      tx,
    );

    expect(
      tx.stockMovement.create,
    ).toHaveBeenCalledWith({
      data: expect.objectContaining({
        performedById: userId,
        movementType: 'RECEIPT',
      }),
    });
  });

  it('does not change stock when create permission is denied', async () => {
    const tx = {
      project: { findMany: vi.fn().mockResolvedValue([{ status: 'ACTIVE' }]) },
      inventoryStock: {
        findUnique: vi.fn().mockResolvedValue({
          id: stockId,
          batchId: 'batch-123',
          locationId: location.id,
          location,
          batch: {
            material: {
              isActive: true,
            },
          },
        }),
        update: vi.fn(),
        updateMany: vi.fn(),
      },
      stockMovement: {
        create: vi.fn(),
      },
    };

    prismaMock.$transaction.mockImplementation(
      async (
        callback: (
          transaction: typeof tx,
        ) => Promise<unknown>,
      ) => callback(tx),
    );

    authorizationMock.assertPermission.mockRejectedValue(
      new ForbiddenException(
        'Insufficient permissions',
      ),
    );

    await expect(
      service.create(
        {
          inventoryStockId: stockId,
          movementType: 'RECEIPT',
          quantity: '5',
        },
        userId,
      ),
    ).rejects.toThrow(ForbiddenException);

    expect(
      tx.inventoryStock.update,
    ).not.toHaveBeenCalled();

    expect(
      tx.inventoryStock.updateMany,
    ).not.toHaveBeenCalled();

    expect(
      tx.stockMovement.create,
    ).not.toHaveBeenCalled();
  });
  it('does not treat a stock issue on hold as settlement', async () => {
    const updateMany = vi.fn();
    const tx = {
      project: { findMany: vi.fn().mockResolvedValue([{ status: 'ON_HOLD' }]) },
      inventoryStock: {
        findUnique: vi.fn().mockResolvedValue({
          id: stockId, batchId: 'batch', locationId: location.id, location,
          batch: { material: { isActive: true } },
        }),
        updateMany,
      },
    };
    prismaMock.$transaction.mockImplementation(async (work: (client: typeof tx) => unknown) => work(tx));
    await expect(service.create({ inventoryStockId: stockId, movementType: 'ISSUE', quantity: '1' }, userId))
      .rejects.toThrow('ON_HOLD');
    expect(updateMany).not.toHaveBeenCalled();
  });
});
