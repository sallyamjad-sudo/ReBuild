import { assertDamageFloor } from '../damage-waste/damage-stock.js';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  assertExpectedStock,
  assertFingerprint,
  inspectionReviewPermissions,
  matchesBalances,
  previousAdjustment,
  reconciliationPermissions,
  submitStockAdjustment,
} from '../approvals/stock-adjustment.js';
import { AuthorizationService } from '../auth/authorization.service.js';
import type {
  Prisma,
  StockAdjustmentRequest,
} from '../generated/prisma/client.js';
import {
  inventoryLocationScope,
  locationScopeRelations,
  stockLocationFilters,
} from '../inventory-locations/inventory-location-scope.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { auditProject } from '../projects/project-audit.js';
import {
  choice,
  fields,
  optionalText,
  pagination,
  requiredText,
  uuid,
} from '../projects/project-input.js';
import {
  assertLocationAcceptsActivity,
  assertProjectOperations,
  databaseCode,
  serializable,
} from '../projects/project-policy.js';
import {
  assertAdjustmentAllowed,
  assertBalanceFits,
  balanceJson,
  commitments,
  conditions,
  isExpired,
  quantity,
  sum,
  type Balances,
} from './inventory-quantities.js';
import {
  inventoryGrants,
  inventoryLocationFilters,
} from './inventory-scope.js';

const stockInclude = {
  ...commitments,
  location: { include: locationScopeRelations },
  batch: {
    include: {
      material: { include: { category: true } },
      supplier: { select: { companyId: true } },
    },
  },
} satisfies Prisma.InventoryStockInclude;
const balanceKeys = conditions.map((name) => `${name}Quantity` as const);
const inspectionFields = {
  id: true,
  inventoryStockId: true,
  inspectionType: true,
  inspectedAt: true,
  inspectedById: true,
  recordedQuantity: true,
  observedQuantity: true,
  recordedConditions: true,
  observedConditions: true,
  status: true,
  conditionNotes: true,
  resolution: true,
  reviewedAt: true,
  reviewedById: true,
} satisfies Prisma.InventoryInspectionSelect;

const reviewInclude = {
  inventoryStock: { include: stockInclude, omit: { balanceRevision: false } },
} satisfies Prisma.InventoryInspectionInclude;

type Review = Prisma.InventoryInspectionGetPayload<{
  include: typeof reviewInclude;
}>;

function parseBalances(input: unknown): Balances {
  const values = fields(input, balanceKeys);
  return {
    usableQuantity: quantity(values.usableQuantity, 'usable quantity', true),
    quarantinedQuantity: quantity(
      values.quarantinedQuantity,
      'quarantined quantity',
      true,
    ),
    damagedQuantity: quantity(values.damagedQuantity, 'damaged quantity', true),
  };
}

function documentedTotal(balances: Balances) {
  const total = sum(balanceKeys.map((key) => balances[key]));
  return total.gt('999999999999999.999') ? null : total;
}

@Injectable()
export class InventoryControlService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthorizationService,
  ) {}

  threshold(actor: string, input: unknown) {
    const body = fields(input, ['locationId', 'materialId', 'minimumQuantity']);
    const locationId = uuid(body.locationId, 'locationId');
    const materialId = uuid(body.materialId, 'materialId');
    const minimumQuantity = quantity(
      body.minimumQuantity,
      'minimum quantity',
      true,
    );
    return serializable(this.prisma, async (tx) => {
      const location = await tx.inventoryLocation.findUnique({
        where: { id: locationId },
        include: locationScopeRelations,
      });
      if (!location)
        throw new NotFoundException('Inventory location not found');
      const scope = inventoryLocationScope(location);
      await this.auth.assertPermissions(
        actor,
        ['inventory_stock.read', 'inventory.threshold.manage'],
        scope,
        tx,
      );
      await assertProjectOperations(tx, [scope.projectId], 'configure');
      assertLocationAcceptsActivity(location);
      const material = await tx.material.findUnique({
        where: { id: materialId },
        select: { isActive: true, category: { select: { isActive: true } } },
      });
      if (!material) throw new NotFoundException('Material not found');
      if (
        minimumQuantity.gt(0) &&
        (!material.isActive || !material.category.isActive)
      )
        throw new ConflictException('Material or category is inactive');
      const where = { locationId_materialId: { locationId, materialId } };
      const before = await tx.inventoryStockThreshold.findUnique({ where });
      const after = { locationId, materialId, minimumQuantity };
      if (
        before?.minimumQuantity.eq(minimumQuantity) ||
        (!before && minimumQuantity.eq(0))
      )
        return after;
      if (minimumQuantity.eq(0))
        await tx.inventoryStockThreshold.delete({ where });
      else
        await tx.inventoryStockThreshold.upsert({
          where,
          create: after,
          update: { minimumQuantity },
        });
      await auditProject(tx, {
        companyId: scope.companyId,
        projectId: scope.projectId,
        actorUserId: actor,
        entityType: 'InventoryStockThreshold',
        entityId: locationId,
        action: 'INVENTORY_THRESHOLD_SET',
        before: before ?? undefined,
        after,
      });
      return after;
    });
  }

  inspections(actor: string, query: Record<string, unknown>) {
    const { page, pageSize, skip } = pagination(query);
    const stockId =
      query.stockId === undefined ? undefined : uuid(query.stockId, 'stockId');
    const status =
      query.status === undefined
        ? undefined
        : choice(query.status, 'status', [
            'PENDING',
            'REQUIRES_REVIEW',
            'COMPLETED',
          ]);
    return this.prisma.$transaction(
      async (tx) => {
        const grants = await inventoryGrants(this.auth, tx, actor);
        const scopes = grants.filter(
          ({ code }) => code === 'inventory.inspection.read',
        );
        if (!scopes.length)
          throw new ForbiddenException(
            'Inspection history permission is required',
          );
        const location = inventoryLocationFilters(
          grants.filter(({ code }) => code === 'inventory_stock.read'),
          query,
        );
        const where = {
          inventoryStockId: stockId,
          status,
          inventoryStock: {
            location: { AND: [location, { OR: stockLocationFilters(scopes) }] },
          },
        };
        const [items, total] = await Promise.all([
          tx.inventoryInspection.findMany({
            where,
            skip,
            take: pageSize,
            select: {
              ...inspectionFields,
              stockAdjustmentRequests: {
                where: { isOpen: true },
                take: 1,
                select: { approvalRequestId: true, requestedById: true },
              },
            },
            orderBy: [{ inspectedAt: 'desc' }, { id: 'desc' }],
          }),
          tx.inventoryInspection.count({ where }),
        ]);
        return {
          page,
          pageSize,
          total,
          items: items.map(
            ({ stockAdjustmentRequests: [pending], ...inspection }) => ({
              ...inspection,
              reconciliationPending: !!pending,
              approvalRequestId:
                pending?.requestedById === actor
                  ? pending.approvalRequestId
                  : undefined,
            }),
          ),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async count(actor: string, input: unknown) {
    const body = fields(input, [
      'stockId',
      'observed',
      'conditionNotes',
      'requestKey',
    ]);
    const stockId = uuid(body.stockId, 'stockId');
    const requestKey = uuid(body.requestKey, 'requestKey');
    const observed = parseBalances(body.observed);
    const observedConditions = balanceJson(observed);
    const conditionNotes =
      optionalText(body.conditionNotes, 'condition notes', 2000) ?? null;
    const recordCount = () =>
      serializable(this.prisma, async (tx) => {
        const stock = await tx.inventoryStock.findUnique({
          where: { id: stockId },
          include: stockInclude,
          omit: { balanceRevision: false },
        });
        if (!stock) throw new NotFoundException('Inventory stock not found');
        const scope = inventoryLocationScope(stock.location);
        await this.auth.assertPermissions(
          actor,
          ['inventory_stock.read', 'inventory.inspection.count'],
          scope,
          tx,
        );
        const previous = await tx.inventoryInspection.findUnique({
          where: { id: requestKey },
        });
        if (previous) {
          const values = previous.observedConditions as
            typeof observedConditions | null;
          if (
            previous.inspectedById !== actor ||
            previous.inventoryStockId !== stockId ||
            previous.conditionNotes !== conditionNotes ||
            !values ||
            balanceKeys.some((key) => values[key] !== observedConditions[key])
          )
            throw new ConflictException(
              'This request key was used for a different inspection',
            );
          const { stockRevision: _stockRevision, ...record } = previous;
          return record;
        }
        assertLocationAcceptsActivity(stock.location);
        await assertProjectOperations(tx, [scope.projectId], 'initiate');
        const recorded = balanceJson(stock);
        const differs = balanceKeys.some(
          (key) => recorded[key] !== observedConditions[key],
        );
        const result = await tx.inventoryInspection.create({
          data: {
            id: requestKey,
            inventoryStockId: stock.id,
            inspectedById: actor,
            inspectionType: 'STOCK_COUNT',
            inspectedAt: new Date(),
            stockRevision: stock.balanceRevision,
            recordedQuantity: documentedTotal(stock),
            observedQuantity: documentedTotal(observed),
            recordedConditions: recorded,
            observedConditions,
            conditionNotes,
            status: differs ? 'REQUIRES_REVIEW' : 'COMPLETED',
            resolution: differs ? null : 'MATCHED',
          },
          select: inspectionFields,
        });
        await auditProject(tx, {
          companyId: scope.companyId,
          projectId: scope.projectId,
          actorUserId: actor,
          entityType: 'InventoryInspection',
          entityId: result.id,
          action: 'INVENTORY_COUNT_RECORDED',
          after: result,
        });
        return result;
      });
    try {
      return await recordCount();
    } catch (error) {
      if (databaseCode(error, 'P2002')) return recordCount();
      throw error;
    }
  }

  async review(actor: string, id: string, input: unknown) {
    const body = fields(input, ['decision', 'reason', 'requestKey']);
    const decision = choice(body.decision, 'decision', ['APPLY', 'DISMISS']);
    const reason = requiredText(body.reason, 'reason', 1000);
    const resolution = decision === 'APPLY' ? 'APPLIED' : 'DISMISSED';
    const key =
      body.requestKey === undefined ? id : uuid(body.requestKey, 'requestKey');
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(['RECONCILIATION', id, reason]))
      .digest('hex');
    const review = () =>
      serializable(this.prisma, async (tx) => {
        const inspection = await tx.inventoryInspection.findUnique({
          where: { id },
          include: reviewInclude,
        });
        if (!inspection)
          throw new NotFoundException('Inventory inspection not found');
        const {
          inventoryStock: stock,
          stockRevision: _stockRevision,
          reviewRequestKey: _reviewRequestKey,
          reviewFingerprint: _reviewFingerprint,
          ...record
        } = inspection;
        const scope = inventoryLocationScope(stock.location);
        await this.auth.assertPermissions(
          actor,
          decision === 'APPLY'
            ? reconciliationPermissions
            : inspectionReviewPermissions,
          scope,
          tx,
        );
        if (decision === 'APPLY') {
          const pending = await previousAdjustment(tx, actor, key, fingerprint);
          if (pending) return pending;
          const prior = await tx.inventoryInspection.findUnique({
            where: {
              reviewedById_reviewRequestKey: {
                reviewedById: actor,
                reviewRequestKey: key,
              },
            },
            select: { reviewFingerprint: true },
          });
          if (prior) assertFingerprint(prior.reviewFingerprint, fingerprint);
          if (
            await tx.stockMovement.findUnique({
              where: {
                performedById_requestKey: {
                  performedById: actor,
                  requestKey: key,
                },
              },
              select: { id: true },
            })
          )
            throw new ConflictException(
              'This request key was used for a different operation',
            );
        }
        if (
          await tx.stockAdjustmentRequest.findFirst({
            where: { inspectionId: id, isOpen: true },
            select: { id: true },
          })
        )
          throw new ConflictException(
            'Resolve the pending reconciliation approval before reviewing this inspection',
          );
        if (inspection.status === 'COMPLETED') {
          if (record.resolution === resolution) return record;
          throw new ConflictException('Inspection has already been resolved');
        }
        this.assertReviewable(inspection);
        await assertProjectOperations(tx, [scope.projectId], 'settle');
        if (decision === 'APPLY') {
          const prepared = await this.prepareReconciliation(
            tx,
            inspection,
            actor,
            reason,
            key,
            fingerprint,
          );
          const request = await submitStockAdjustment(
            tx,
            actor,
            scope,
            stock,
            prepared.target,
            {
              kind: 'RECONCILIATION',
              inspectionId: id,
              reason,
              requestKey: key,
              requestFingerprint: fingerprint,
            },
            () => this.assertReconciliationBatch(stock),
          );
          if (request) return request;
          return (await prepared.write()).inspection;
        }
        return this.resolveInspection(
          tx,
          inspection,
          actor,
          reason,
          'DISMISSED',
        );
      });
    try {
      return await review();
    } catch (error) {
      if (databaseCode(error, 'P2002')) return review();
      throw error;
    }
  }

  async prepareApprovedReconciliation(
    tx: Prisma.TransactionClient,
    operation: StockAdjustmentRequest,
  ) {
    const inspection =
      operation.inspectionId &&
      (await tx.inventoryInspection.findUnique({
        where: { id: operation.inspectionId },
        include: reviewInclude,
      }));
    if (
      !inspection ||
      operation.kind !== 'RECONCILIATION' ||
      inspection.status !== 'REQUIRES_REVIEW'
    )
      throw new ConflictException(
        'The inspection is no longer eligible. Record a new count.',
      );
    const stock = inspection.inventoryStock;
    const scope = inventoryLocationScope(stock.location);
    await this.auth.assertPermissions(
      operation.requestedById,
      reconciliationPermissions,
      scope,
      tx,
    );
    await assertProjectOperations(tx, [scope.projectId], 'settle');
    assertExpectedStock(operation, stock, scope);
    this.assertReviewable(inspection);
    this.assertReconciliationBatch(stock);
    const prepared = await this.prepareReconciliation(
      tx,
      inspection,
      operation.requestedById,
      operation.reason,
      operation.requestKey,
      operation.requestFingerprint,
      operation.id,
    );
    if (!matchesBalances(operation.targetBalances, prepared.target))
      throw new ConflictException(
        'The inspection count changed. Record a new count.',
      );
    return async () => ({ movementIds: (await prepared.write()).movementIds });
  }

  private assertReviewable(inspection: Review) {
    if (
      inspection.inspectionType !== 'STOCK_COUNT' ||
      !inspection.observedConditions ||
      !inspection.recordedConditions
    )
      throw new ConflictException(
        'This inspection has no condition-level count to reconcile',
      );
  }

  private assertReconciliationBatch(stock: Review['inventoryStock']) {
    const { batch } = stock;
    if (
      (batch.ownerCompanyId &&
        batch.ownerCompanyId !== stock.location.companyId) ||
      (batch.supplier && batch.supplier.companyId !== stock.location.companyId)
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
  }

  private async prepareReconciliation(
    tx: Prisma.TransactionClient,
    inspection: Review,
    actor: string,
    reason: string,
    key: string,
    fingerprint: string,
    stockAdjustmentRequestId?: string,
  ) {
    const stock = inspection.inventoryStock;
    assertLocationAcceptsActivity(stock.location);
    if (inspection.stockRevision !== stock.balanceRevision)
      throw new ConflictException(
        'Stock changed after inspection. Record a new count.',
      );
    const target = parseBalances(inspection.observedConditions);
    if (
      isExpired(stock.batch.expiresAt) &&
      target.usableQuantity.gt(stock.usableQuantity)
    )
      throw new ConflictException(
        'Expired stock cannot be added to the usable balance',
      );
    assertAdjustmentAllowed(stock, target);
    if (target.quarantinedQuantity.lt(stock.quarantinedQuantity) || target.damagedQuantity.lt(stock.damagedQuantity))
      await assertDamageFloor(tx, stock.id, target);
    const changes = conditions
      .map((condition) => {
        const field = `${condition}Quantity` as const;
        const delta = target[field].minus(stock[field]);
        assertBalanceFits(delta.abs());
        return { condition, delta };
      })
      .filter(({ delta }) => !delta.eq(0));

    return {
      target,
      write: async () => {
        const movementIds: string[] = [];
        const { companyId, projectId } = inventoryLocationScope(stock.location);
        await tx.inventoryStock.update({
          where: { id: stock.id },
          data: target,
        });
        for (const { condition, delta } of changes) {
          const movement = await tx.stockMovement.create({
            data: {
              batchId: stock.batchId,
              sourceLocationId: delta.lt(0) ? stock.locationId : null,
              destinationLocationId: delta.gt(0) ? stock.locationId : null,
              movementType: 'ADJUSTMENT',
              quantity: delta.abs(),
              condition,
              reason,
              referenceId: inspection.id,
              performedById: actor,
              stockAdjustmentRequestId,
            },
          });
          movementIds.push(movement.id);
          await auditProject(tx, {
            companyId,
            projectId,
            actorUserId: actor,
            entityType: 'StockMovement',
            entityId: movement.id,
            action: 'STOCK_RECONCILED',
            before: { balances: balanceJson(stock) },
            after: { ...movement, balances: balanceJson(target) },
          });
        }
        const resolved = await this.resolveInspection(
          tx,
          inspection,
          actor,
          reason,
          'APPLIED',
          key,
          fingerprint,
        );
        return { inspection: resolved, movementIds };
      },
    };
  }

  private async resolveInspection(
    tx: Prisma.TransactionClient,
    inspection: Review,
    actor: string,
    reason: string,
    resolution: 'APPLIED' | 'DISMISSED',
    reviewRequestKey?: string,
    reviewFingerprint?: string,
  ) {
    const after = await tx.inventoryInspection.update({
      where: { id: inspection.id },
      select: inspectionFields,
      data: {
        status: 'COMPLETED',
        reviewedById: actor,
        reviewedAt: new Date(),
        resolution,
        reviewRequestKey,
        reviewFingerprint,
      },
    });
    await auditProject(tx, {
      ...inventoryLocationScope(inspection.inventoryStock.location),
      actorUserId: actor,
      entityType: 'InventoryInspection',
      entityId: inspection.id,
      action: `INVENTORY_COUNT_${resolution}`,
      before: inspection,
      after: { ...after, reason },
    });
    return after;
  }
}
