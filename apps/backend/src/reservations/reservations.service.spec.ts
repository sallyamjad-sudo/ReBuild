
import {
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { vi } from 'vitest';

import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthorizationService } from '../auth/authorization.service.js';
import { ReservationsService } from './reservations.service.js';

describe('ReservationsService security', () => {
  let service: ReservationsService;

  const userId = '11111111-1111-4111-8111-111111111111';
  const reservationId = '22222222-2222-4222-8222-222222222222';
  const requestItemId = '33333333-3333-4333-8333-333333333333';
  const stockId = '44444444-4444-4444-8444-444444444444';

  const location = {
    companyId: 'company-1',
    siteId: 'site-1',
    warehouseId: null,
    isActive: true,
    site: {
      status: 'ACTIVE',
      projectId: 'project-1',
      project: {
        companyId: 'company-1',
      },
    },
    warehouse: null,
  };

  const requestItem = {
    id: requestItemId,
    request: {
      companyId: 'company-1',
      projectId: 'project-1',
      siteId: 'site-1',
      status: 'SUBMITTED',
    },
    materialId: 'material-1',
    material: {
      isActive: true,
      baseUnit: 'PCS',
      category: { isActive: true, categoryAttributes: [] },
      materialAttributeValues: [],
    },
    requestedQuantity: new Prisma.Decimal(10),
    unit: 'PCS',
    materialDemands: [], singleBatchOnly: false,
  };

  const stock = {
    id: stockId,
    batchId: 'batch-1',
    locationId: 'location-1',
    location,
    usableQuantity: new Prisma.Decimal(20),
    batch: {
      materialId: 'material-1',
      material: {
        isActive: true,
      },
    },
  };

  const reservation = {
    id: reservationId,
    requestItemId,
    inventoryStockId: stockId,
    reservedById: userId,
    status: 'ACTIVE',
    quantity: new Prisma.Decimal(2),
    requestItem,
    inventoryStock: stock,
    projectAllocation: null,
  };

  const prismaMock = {
    reservation: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
    },
    $transaction: vi.fn(),
  };

  const authorizationMock = {
    assertPermission: vi.fn(),
  };

  beforeEach(async () => {
    vi.resetAllMocks();

    authorizationMock.assertPermission.mockResolvedValue(
      undefined,
    );

    const module: TestingModule =
      await Test.createTestingModule({
        providers: [
          ReservationsService,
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

    service = module.get<ReservationsService>(
      ReservationsService,
    );
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('rejects reading without authentication', async () => {
    await expect(
      service.findOne(reservationId),
    ).rejects.toThrow(UnauthorizedException);

    expect(
      prismaMock.reservation.findUnique,
    ).not.toHaveBeenCalled();
  });

  it('allows reading when both scopes are authorized', async () => {
    prismaMock.reservation.findUnique.mockResolvedValue(
      reservation,
    );

    const result = await service.findOne(
      reservationId,
      userId,
    );

    expect(result.id).toBe(reservationId);

    expect(
      authorizationMock.assertPermission,
    ).toHaveBeenCalledWith(
      userId,
      'reservation.read',
      {
        companyId: 'company-1',
        projectId: 'project-1',
        siteId: 'site-1',
      },
    );

    expect(
      authorizationMock.assertPermission,
    ).toHaveBeenCalledWith(
      userId,
      'reservation.read',
      {
        companyId: 'company-1',
        projectId: 'project-1',
        siteId: 'site-1',
      },
    );
  });

  it('rejects reading without project permission', async () => {
    prismaMock.reservation.findUnique.mockResolvedValue(
      reservation,
    );

    authorizationMock.assertPermission.mockRejectedValue(
      new ForbiddenException(
        'Insufficient permissions',
      ),
    );

    await expect(
      service.findOne(reservationId, userId),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects access when stock location permission is denied', async () => {
    prismaMock.reservation.findUnique.mockResolvedValue(
      reservation,
    );

    authorizationMock.assertPermission.mockImplementation(
      async (
        _userId: string,
        _permission: string,
        scope: { siteId?: string },
      ) => {
        if (scope.siteId) {
          throw new ForbiddenException(
            'Stock location access denied',
          );
        }
      },
    );

    await expect(
      service.findOne(reservationId, userId),
    ).rejects.toThrow(ForbiddenException);
  });

  it('filters unauthorized reservations from the list', async () => {
    const deniedReservation = {
      ...reservation,
      id: '55555555-5555-4555-8555-555555555555',
      requestItem: {
        ...requestItem,
        request: {
          ...requestItem.request,
          projectId: 'other-project',
        },
      },
      inventoryStock: {
        ...stock,
        location: {
          ...location,
          site: {
            projectId: 'other-project',
            project: {
              companyId: 'company-1',
            },
          },
        },
      },
    };

    prismaMock.reservation.findMany.mockResolvedValue([
      reservation,
      deniedReservation,
    ]);

    authorizationMock.assertPermission.mockImplementation(
      async (
        _userId: string,
        _permission: string,
        scope: { projectId?: string },
      ) => {
        if (scope.projectId === 'other-project') {
          throw new ForbiddenException(
            'Insufficient permissions',
          );
        }
      },
    );

    const result = await service.findAll(
      undefined,
      undefined,
      undefined,
      userId,
    );

    expect(result).toHaveLength(1);
    expect(result[0].id).toBe(reservationId);
  });

  it('rejects creating without authentication', async () => {
    await expect(
      service.create({
        requestItemId,
        inventoryStockId: stockId,
        quantity: '2',
      }),
    ).rejects.toThrow(UnauthorizedException);

    expect(
      prismaMock.$transaction,
    ).not.toHaveBeenCalled();
  });

  it('does not close a reservation without permission', async () => {
    const tx = {
      site: { findFirst: vi.fn().mockResolvedValue({ id: 'site-1' }) },
      reservation: {
        findUnique: vi.fn().mockResolvedValue(
          reservation,
        ),
        updateMany: vi.fn(),
        findUniqueOrThrow: vi.fn(),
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
      service.close(
        reservationId,
        { status: 'CANCELLED' },
        userId,
      ),
    ).rejects.toThrow(ForbiddenException);

    expect(
      tx.reservation.updateMany,
    ).not.toHaveBeenCalled();
  });

  it('allows closing an authorized active reservation', async () => {
    const tx = {
      transferItem: { findFirst: vi.fn().mockResolvedValue(null) },
      project: { findMany: vi.fn().mockResolvedValue([{ status: 'ON_HOLD' }]) },
      site: { findFirst: vi.fn().mockResolvedValue({ id: 'site-1' }) },
      reservation: {
        findUnique: vi.fn().mockResolvedValue(
          reservation,
        ),
        updateMany: vi.fn().mockResolvedValue({
          count: 1,
        }),
        findUniqueOrThrow: vi.fn().mockResolvedValue({
          ...reservation,
          status: 'RELEASED',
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

    const result = await service.close(
      reservationId,
      { status: 'RELEASED' },
      userId,
    );

    expect(result.status).toBe('RELEASED');

    expect(
      authorizationMock.assertPermission,
    ).toHaveBeenCalledWith(
      userId,
      'reservation.close',
      expect.objectContaining({
        companyId: 'company-1',
        projectId: 'project-1',
      }),
      tx,
    );

    expect(
      tx.reservation.updateMany,
    ).toHaveBeenCalledWith({
      where: {
        id: reservationId,
        status: 'ACTIVE',
      },
      data: {
        status: 'RELEASED',
        releasedAt: expect.any(Date),
      },
    });
  });

  it('uses the authenticated user when creating a reservation', async () => {
    const tx = {
      site: { findFirst: vi.fn().mockResolvedValue({ id: 'site-1' }) },
      materialRequestItem: {
        findUnique: vi.fn().mockResolvedValue(
          requestItem,
        ),
      },
      inventoryStock: {
        findUnique: vi.fn().mockResolvedValue(
          stock,
        ),
      },
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: userId,
          status: 'ACTIVE',
        }),
      },
      project: {
        findUnique: vi.fn().mockResolvedValue({
          status: 'ACTIVE',
          companyId: 'company-1',
        }),
      },
      reservation: {
        findMany: vi.fn().mockResolvedValue([]),
        aggregate: vi.fn().mockResolvedValue({
          _sum: { quantity: null },
        }),
        create: vi.fn().mockResolvedValue({
          id: reservationId,
          reservedById: userId,
        }),
      },
      projectAllocation: {
        aggregate: vi.fn().mockResolvedValue({
          _sum: { quantity: null },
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
        requestItemId,
        inventoryStockId: stockId,
        quantity: '2',
      },
      userId,
    );

    expect(
      authorizationMock.assertPermission,
    ).toHaveBeenCalledWith(
      userId,
      'reservation.create',
      expect.objectContaining({
        companyId: 'company-1',
        projectId: 'project-1',
      }),
      tx,
    );

    expect(
      tx.reservation.create,
    ).toHaveBeenCalledWith({
      data: expect.objectContaining({
        reservedById: userId,
        quantity: new Prisma.Decimal(2),
        status: 'ACTIVE',
      }),
    });
  });
});
