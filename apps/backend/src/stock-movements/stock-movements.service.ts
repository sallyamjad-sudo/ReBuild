import { assertDamageFloor } from '../damage-waste/damage-stock.js';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import {
  assertExpectedStock,
  assertFingerprint,
  directAdjustmentPermissions,
  matchesBalances,
  previousAdjustment,
  submitStockAdjustment,
} from '../approvals/stock-adjustment.js';
import { AuthorizationService } from '../auth/authorization.service.js';
import {
  Prisma,
  type StockAdjustmentRequest,
} from '../generated/prisma/client.js';
import {
  inventoryLocationScope,
  locationScopeRelations,
  stockLocationFilters,
} from '../inventory-locations/inventory-location-scope.js';
import { assertBatchCanEnterCompany } from '../material-batches/material-batch-scope.js';
import { auditProject } from '../projects/project-audit.js';
import {
  choice,
  fields,
  optionalText,
  requiredText,
  uuid,
} from '../projects/project-input.js';
import {
  assertLocationAcceptsActivity,
  assertProjectOperations,
  databaseCode,
  ownerProjectId,
  serializable,
} from '../projects/project-policy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  assertAdjustmentAllowed,
  assertBalanceFits,
  availability,
  balanceJson,
  commitments,
  conditions,
  isExpired,
  quantity,
  type Condition,
} from '../inventory/inventory-quantities.js';

export function movementScope(
  scopes: Prisma.InventoryLocationWhereInput[],
): Prisma.StockMovementWhereInput {
  return {
    AND: [
      {
        OR: [
          { sourceLocationId: { not: null } },
          { destinationLocationId: { not: null } },
        ],
      },
      { OR: [{ sourceLocationId: null }, { sourceLocation: { OR: scopes } }] },
      {
        OR: [
          { destinationLocationId: null },
          { destinationLocation: { OR: scopes } },
        ],
      },
    ],
  };
}

export const movementOrder = [
  { createdAt: 'desc' },
  { id: 'desc' },
] satisfies Prisma.StockMovementOrderByWithRelationInput[];
export const movementFields = {
  id: true,
  batchId: true,
  sourceLocationId: true,
  destinationLocationId: true,
  quantity: true,
  movementType: true,
  referenceId: true,
  performedById: true,
  createdAt: true,
  reason: true,
  condition: true,
} satisfies Prisma.StockMovementSelect;

const movementStock = {
  ...commitments,
  batch: {
    include: {
      material: { include: { category: true } },
      supplier: { select: { companyId: true, status: true } },
    },
  },
  location: { include: locationScopeRelations },
} satisfies Prisma.InventoryStockInclude;

type MovementStock = Prisma.InventoryStockGetPayload<{
  include: typeof movementStock;
}>;
type MovementInput = {
  type: 'RECEIPT' | 'ISSUE' | 'ADJUSTMENT';
  amount: Prisma.Decimal;
  condition: Condition;
  subtract: boolean;
  key: string;
  fingerprint: string;
  reason?: string | null;
};

@Injectable()
export class StockMovementsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorization: AuthorizationService,
  ) {}

  private requireUser(userId?: string) {
    if (!userId) throw new UnauthorizedException('Authentication required');
    return userId;
  }

  async create(input: unknown, userId?: string) {
    const actor = this.requireUser(userId);
    const body = fields(input, [
      'inventoryStockId',
      'batchId',
      'locationId',
      'movementType',
      'quantity',
      'requestKey',
      'reason',
      'condition',
      'direction',
    ]);
    const type = choice(body.movementType, 'movementType', [
      'RECEIPT',
      'ISSUE',
      'ADJUSTMENT',
    ]);
    const stockId =
      body.inventoryStockId === undefined
        ? undefined
        : uuid(body.inventoryStockId, 'inventoryStockId');
    const opening = !stockId && type === 'RECEIPT';
    if (!stockId && !opening)
      throw new BadRequestException('inventoryStockId is required');
    if (
      stockId &&
      (body.batchId !== undefined || body.locationId !== undefined)
    )
      throw new BadRequestException(
        'Choose either a stock record or an opening balance',
      );
    const batchId = opening ? uuid(body.batchId, 'batchId') : undefined;
    const locationId = opening
      ? uuid(body.locationId, 'locationId')
      : undefined;
    const amount = quantity(body.quantity);
    const key = uuid(body.requestKey, 'requestKey');
    const reason =
      type === 'ADJUSTMENT'
        ? requiredText(body.reason, 'reason', 1000)
        : optionalText(body.reason, 'reason', 1000);
    if (
      type === 'ISSUE' &&
      (body.condition !== undefined || body.direction !== undefined)
    )
      throw new BadRequestException('Issues use usable stock');
    if (type !== 'ADJUSTMENT' && body.direction !== undefined)
      throw new BadRequestException('Direction applies only to adjustments');
    const condition =
      body.condition === undefined && type !== 'ADJUSTMENT'
        ? 'usable'
        : choice(body.condition, 'condition', conditions);
    const subtract =
      type === 'ISSUE' ||
      (type === 'ADJUSTMENT' &&
        choice(body.direction, 'direction', ['increase', 'decrease']) ===
          'decrease');
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify([
          stockId,
          batchId,
          locationId,
          type,
          amount.toString(),
          reason ?? null,
          condition,
          subtract,
        ]),
      )
      .digest('hex');

    const apply = () =>
      serializable(this.prisma, async (tx) => {
        let stock = stockId
          ? await tx.inventoryStock.findUnique({
              where: { id: stockId },
              include: movementStock,
              omit: { balanceRevision: false },
            })
          : null;
        const location =
          stock?.location ??
          (locationId &&
            (await tx.inventoryLocation.findUnique({
              where: { id: locationId },
              include: locationScopeRelations,
            })));
        if (!location)
          throw new NotFoundException('Inventory stock or location not found');
        const scope = inventoryLocationScope(location);
        await this.authorization.assertPermissions(
          actor,
          [
            type === 'ADJUSTMENT'
              ? 'inventory.adjust'
              : 'stock_movement.create',
            ...(opening ? ['inventory_stock.create'] : []),
          ],
          scope,
          tx,
        );
        const pending = await previousAdjustment(tx, actor, key, fingerprint);
        if (pending) return pending;
        const priorReview = await tx.inventoryInspection.findUnique({
          where: {
            reviewedById_reviewRequestKey: {
              reviewedById: actor,
              reviewRequestKey: key,
            },
          },
          select: { id: true },
        });
        if (priorReview)
          throw new ConflictException(
            'This request key was used for a different operation',
          );
        const previous = await tx.stockMovement.findUnique({
          where: {
            performedById_requestKey: { performedById: actor, requestKey: key },
          },
          select: { ...movementFields, requestFingerprint: true },
        });
        if (previous) {
          const { requestFingerprint, ...movement } = previous;
          assertFingerprint(requestFingerprint, fingerprint);
          return movement;
        }
        const projectId = ownerProjectId(location);
        await assertProjectOperations(tx, [projectId], 'initiate');
        assertLocationAcceptsActivity(location);

        if (batchId) {
          const batch = await tx.materialBatch.findUnique({
            where: { id: batchId },
            include: movementStock.batch.include,
          });
          if (!batch)
            throw new NotFoundException('Available material batch not found');
          await assertBatchCanEnterCompany(tx, batch, location.companyId);
          stock = await tx.inventoryStock.create({
            data: { batchId, locationId: location.id },
            include: movementStock,
            omit: { balanceRevision: false },
          });
        }
        if (!stock) throw new NotFoundException('Inventory stock not found');
        const prepared = await this.prepareMovement(
          tx,
          stock,
          actor,
          {
            type,
            amount,
            condition,
            subtract,
            key,
            fingerprint,
            reason,
          },
          { opening },
        );
        if (type === 'ADJUSTMENT') {
          const request = await submitStockAdjustment(
            tx,
            actor,
            scope,
            stock,
            prepared.target,
            {
              kind: 'DIRECT',
              quantity: amount,
              condition,
              subtract,
              reason: requiredText(reason, 'reason', 1000),
              requestKey: key,
              requestFingerprint: fingerprint,
            },
          );
          if (request) return request;
        }
        return prepared.write();
      });

    try {
      return await apply();
    } catch (error) {
      if (!databaseCode(error, 'P2002')) throw error;
      // A simultaneous duplicate can hit the unique index before a serialization retry.
      try {
        return await apply();
      } catch (retryError) {
        if (databaseCode(retryError, 'P2002'))
          throw new ConflictException(
            'Stock is already registered for this batch and location',
          );
        throw retryError;
      }
    }
  }

  async prepareApprovedAdjustment(
    tx: Prisma.TransactionClient,
    operation: StockAdjustmentRequest,
  ) {
    const stock = await tx.inventoryStock.findUnique({
      where: { id: operation.inventoryStockId },
      include: movementStock,
      omit: { balanceRevision: false },
    });
    if (!stock || operation.kind !== 'DIRECT' || operation.subtract === null)
      throw new ConflictException(
        'The stored adjustment is no longer available.',
      );
    const scope = inventoryLocationScope(stock.location);
    await this.authorization.assertPermissions(
      operation.requestedById,
      directAdjustmentPermissions,
      scope,
      tx,
    );
    await assertProjectOperations(tx, [scope.projectId], 'initiate');
    assertLocationAcceptsActivity(stock.location);
    assertExpectedStock(operation, stock, scope);
    const prepared = await this.prepareMovement(
      tx,
      stock,
      operation.requestedById,
      {
        type: 'ADJUSTMENT',
        amount: quantity(operation.quantity?.toString()),
        condition: choice(operation.condition, 'condition', conditions),
        subtract: operation.subtract,
        key: operation.requestKey,
        fingerprint: operation.requestFingerprint,
        reason: operation.reason,
      },
      { stockAdjustmentRequestId: operation.id },
    );
    if (!matchesBalances(operation.targetBalances, prepared.target))
      throw new ConflictException(
        'The adjustment no longer matches the submitted balances.',
      );
    return async () => ({ movementIds: [(await prepared.write()).id] });
  }

  // Called inside the purchase receipt's serializable transaction only.
  async postPurchaseReceipt(tx: Prisma.TransactionClient, actor: string, receiptId: string,
    batchId: string, locationId: string, amounts: Record<Condition, Prisma.Decimal>) {
    const stock = await tx.inventoryStock.upsert({
      where: { batchId_locationId: { batchId, locationId } },
      create: { batchId, locationId }, update: {},
      include: movementStock, omit: { balanceRevision: false },
    });
    for (const condition of conditions) {
      const amount = amounts[condition];
      if (amount.isZero()) continue;
      const prepared = await this.prepareMovement(tx, stock, actor, {
        type: 'RECEIPT', condition, amount, subtract: false, key: randomUUID(),
        fingerprint: createHash('sha256').update(receiptId + ':' + condition).digest('hex'),
        reason: 'Purchase receipt ' + receiptId,
      }, {});
      await prepared.write();
      Object.assign(stock, prepared.target);
    }
  }

  private async prepareMovement(
    tx: Prisma.TransactionClient,
    stock: MovementStock,
    actor: string,
    input: MovementInput,
    {
      opening,
      stockAdjustmentRequestId,
    }: { opening?: boolean; stockAdjustmentRequestId?: string },
  ) {
    const { type, amount, condition, subtract, key, fingerprint, reason } =
      input;
    const { batch, location } = stock;
    if (
      (batch.ownerCompanyId && batch.ownerCompanyId !== location.companyId) ||
      (batch.supplier && batch.supplier.companyId !== location.companyId)
    )
      throw new ConflictException('Batch is unavailable for this location');
    if (
      !batch.isActive ||
      !batch.material.isActive ||
      !batch.material.category.isActive
    )
      throw new ConflictException(
        'Inventory batch, material, or category is inactive',
      );
    if (type === 'RECEIPT' && !opening)
      await assertBatchCanEnterCompany(tx, batch, location.companyId);
    if (
      isExpired(batch.expiresAt) &&
      (type === 'ISSUE' || (!subtract && condition === 'usable'))
    )
      throw new ConflictException(
        'Expired batch cannot be issued or added as usable stock',
      );
    if (
      type === 'ISSUE' &&
      (stock.reservations.length ||
        stock.projectAllocations.some(({ quantity }) => quantity.gt(0)))
    )
      throw new ConflictException(
        'Stock has reservations or allocations; use the dedicated fulfillment workflow',
      );
    const field = `${condition}Quantity` as const;
    const nextQuantity = stock[field].plus(
      subtract ? amount.negated() : amount,
    );
    assertBalanceFits(nextQuantity);
    const target = { ...stock, [field]: nextQuantity };
    if (type === 'ADJUSTMENT') {
      assertAdjustmentAllowed(stock, target);
      if (subtract && condition !== 'usable') await assertDamageFloor(tx, stock.id, target);
    } else if (availability(stock).issues.length)
      throw new ConflictException(
        'Review inconsistent stock before recording a movement',
      );

    return {
      target,
      write: async () => {
        await tx.inventoryStock.update({
          where: { id: stock.id },
          data: { [field]: nextQuantity },
        });
        const movement = await tx.stockMovement.create({
          data: {
            batchId: stock.batchId,
            sourceLocationId: subtract ? location.id : null,
            destinationLocationId: subtract ? null : location.id,
            movementType: type,
            quantity: amount,
            performedById: actor,
            reason,
            condition,
            requestKey: key,
            requestFingerprint: fingerprint,
            referenceId: stock.id,
            stockAdjustmentRequestId,
          },
          select: movementFields,
        });
        await auditProject(tx, {
          companyId: location.companyId,
          projectId: ownerProjectId(location),
          actorUserId: actor,
          entityId: movement.id,
          entityType: 'StockMovement',
          action: `STOCK_${type}`,
          before: { balances: balanceJson(stock) },
          after: { ...movement, balances: balanceJson(target) },
        });
        return movement;
      },
    };
  }

  async findAll(batchId?: string, userId?: string) {
    const actor = this.requireUser(userId);
    const scopes = stockLocationFilters(
      await this.authorization.grants(actor, ['stock_movement.read']),
    );
    if (!scopes.length) return [];
    return this.prisma.stockMovement.findMany({
      where: {
        ...movementScope(scopes),
        batchId: batchId ? uuid(batchId, 'batchId') : undefined,
      },
      orderBy: movementOrder,
      select: movementFields,
    });
  }

  async findOne(id: string, userId?: string) {
    const actor = this.requireUser(userId);
    const scopes = stockLocationFilters(
      await this.authorization.grants(actor, ['stock_movement.read']),
    );
    const movement = await this.prisma.stockMovement.findFirst({
      where: { ...movementScope(scopes), id },
      select: movementFields,
    });
    if (!movement) throw new NotFoundException('Stock movement not found');
    return movement;
  }
}
