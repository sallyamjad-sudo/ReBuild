import { randomUUID } from 'node:crypto';
import {
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthorizationService } from '../auth/authorization.service.js';
import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { StockMovementsService } from './stock-movements.service.js';

function fixture() {
  const userId = randomUUID();
  const stockId = randomUUID();
  const companyId = randomUUID();
  const projectId = randomUUID();
  const siteId = randomUUID();
  const scope = { companyId, projectId, siteId };
  const location = {
    id: randomUUID(),
    companyId,
    siteId,
    warehouseId: null,
    isActive: true,
    warehouse: null,
    site: { projectId, status: 'ACTIVE', project: { companyId } },
  };
  const batchId = randomUUID();
  const stock = {
    id: stockId,
    batchId,
    locationId: location.id,
    location,
    batch: {
      id: batchId,
      ownerCompanyId: companyId,
      isActive: true,
      supplier: null,
      material: { isActive: true, category: { isActive: true } },
    },
    usableQuantity: new Prisma.Decimal(10),
    damagedQuantity: new Prisma.Decimal(0),
    quarantinedQuantity: new Prisma.Decimal(0),
    reservations: [],
    projectAllocations: [],
  };
  const movement = { id: randomUUID(), quantity: '5', performedById: userId };
  const tx = {
    stockAdjustmentRequest: { findUnique: vi.fn().mockResolvedValue(null) },
    inventoryInspection: { findUnique: vi.fn().mockResolvedValue(null) },
    project: { findMany: vi.fn().mockResolvedValue([{ status: 'ACTIVE' }]) },
    inventoryStock: {
      findUnique: vi.fn().mockResolvedValue(stock),
      findFirst: vi.fn().mockResolvedValue(null),
      update: vi.fn(),
    },
    stockMovement: {
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue(movement),
    },
    auditLog: { create: vi.fn() },
  };
  const prisma = {
    stockMovement: {
      findFirst: vi.fn().mockResolvedValue(movement),
      findMany: vi.fn().mockResolvedValue([movement]),
    },
    $transaction: vi
      .fn()
      .mockImplementation((run: (client: typeof tx) => unknown) => run(tx)),
  };
  const auth = {
    grants: vi.fn().mockResolvedValue([scope]),
    assertPermissions: vi.fn(),
  };
  const input = {
    inventoryStockId: stockId,
    requestKey: randomUUID(),
    movementType: 'RECEIPT',
    quantity: '5',
  };
  const service = new StockMovementsService(
    prisma as unknown as PrismaService,
    auth as unknown as AuthorizationService,
  );
  return { prisma, service, tx, userId, auth, scope, input, movement };
}

describe('StockMovementsService', () => {
  it('requires an authenticated actor for reads and writes', async () => {
    const { service, prisma, input } = fixture();
    await expect(service.findOne(randomUUID())).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(service.create(input)).rejects.toThrow(UnauthorizedException);
    expect(prisma.stockMovement.findFirst).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('uses the authorized scope for both movement endpoints in list and detail queries', async () => {
    const { service, prisma, userId, movement } = fixture();
    expect(await service.findAll(undefined, userId)).toEqual([movement]);
    expect(await service.findOne(movement.id, userId)).toEqual(movement);
    const constraints = expect.arrayContaining([
      {
        OR: [
          { sourceLocationId: null },
          { sourceLocation: { OR: expect.any(Array) } },
        ],
      },
      {
        OR: [
          { destinationLocationId: null },
          { destinationLocation: { OR: expect.any(Array) } },
        ],
      },
    ]);
    expect(prisma.stockMovement.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ AND: constraints }),
      }),
    );
    expect(prisma.stockMovement.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ AND: constraints, id: movement.id }),
      }),
    );
    prisma.stockMovement.findFirst.mockResolvedValueOnce(null);
    await expect(service.findOne(movement.id, userId)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('writes the authenticated actor and persists the request key and audit', async () => {
    const { service, tx, input, auth, userId, scope, movement } = fixture();
    await expect(service.create(input, userId)).resolves.toEqual(movement);
    expect(auth.assertPermissions).toHaveBeenCalledWith(
      userId,
      ['stock_movement.create'],
      scope,
      tx,
    );
    expect(tx.stockMovement.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          performedById: userId,
          movementType: 'RECEIPT',
          requestKey: input.requestKey,
        }),
      }),
    );
    expect(tx.auditLog.create).toHaveBeenCalled();
  });

  it('leaves stock unchanged when write permission is denied', async () => {
    const { service, tx, input, auth, userId } = fixture();
    auth.assertPermissions.mockRejectedValueOnce(new ForbiddenException());
    await expect(service.create(input, userId)).rejects.toThrow(
      ForbiddenException,
    );
    expect(tx.inventoryStock.update).not.toHaveBeenCalled();
    expect(tx.stockMovement.create).not.toHaveBeenCalled();
  });

  it('does not treat a generic issue on hold as settlement', async () => {
    const { service, tx, input, userId } = fixture();
    tx.project.findMany.mockResolvedValueOnce([{ status: 'ON_HOLD' }]);
    await expect(
      service.create({ ...input, movementType: 'ISSUE' }, userId),
    ).rejects.toThrow('ON_HOLD');
    expect(tx.inventoryStock.update).not.toHaveBeenCalled();
  });
});
