import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { AuthorizationService } from '../auth/authorization.service.js';
import type { DamageReport, Prisma } from '../generated/prisma/client.js';
import { quantity } from '../inventory/inventory-quantities.js';
import {
  inventoryLocationScope,
  locationScopeRelations,
} from '../inventory-locations/inventory-location-scope.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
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
  serializable,
} from '../projects/project-policy.js';
import { DamageEvidenceStore } from './damage-evidence.js';
import {
  applyDamageAction,
  actionFields,
  authority,
  type DamageAction,
} from './damage-actions.js';
import { DamageReadService } from './damage-read.service.js';
import {
  damagePermissions as p,
  reasons,
  requireCapacity,
} from './damage-rules.js';
import {
  affectedField,
  createReceiptDamage,
  damageEvent,
  damageMovement,
  damageStockInclude,
  heldByCondition,
  lockDamageStock,
  newReportCode,
  notifyDamage,
  notifyRepeatDamage,
  reconcileDamageReservations,
  stockScope,
} from './damage-stock.js';

const active = ['REPORTED', 'UNDER_INSPECTION', 'ASSESSED'] as const;
const evidenceStages = [
  'INITIAL',
  'ASSESSMENT',
  'BEFORE_RECOVERY',
  'AFTER_RECOVERY',
  'VERIFICATION',
  'WASTE_COMPLETION',
] as const;

function fingerprint(value: unknown) {
  const serialized = JSON.stringify(value, (_key, entry: unknown) => {
    if (entry && typeof entry === 'object' && !Array.isArray(entry))
      return Object.fromEntries(
        Object.entries(entry).sort(([a], [b]) => a.localeCompare(b)),
      );
    return entry;
  });
  return createHash('sha256').update(serialized).digest('hex');
}
function assertReplay(prior: string | null, incoming: string) {
  if (prior !== incoming)
    throw new ConflictException(
      'Request key was already used with different details',
    );
}
function open(report: DamageReport) {
  if (
    !report.sourceCondition ||
    report.heldQuantity === null ||
    !active.some((status) => status === report.status)
  )
    throw new ConflictException(
      'This damage case is closed or has no verified inventory ownership',
    );
  return { condition: report.sourceCondition, held: report.heldQuantity };
}

@Injectable()
export class DamageWasteService {
  constructor(
    private readonly db: PrismaService,
    private readonly auth: AuthorizationService,
    private readonly notifications: NotificationsService,
    private readonly evidence: DamageEvidenceStore,
    private readonly read: DamageReadService,
  ) {}

  private async write<T>(work: (tx: Prisma.TransactionClient) => Promise<T>) {
    try {
      return await serializable(this.db, work);
    } catch (error) {
      if (!databaseCode(error, 'P2002')) throw error;
      return serializable(this.db, work);
    }
  }

  private async stock(
    tx: Prisma.TransactionClient,
    actor: string,
    id: string,
    code: string,
  ) {
    const stock = await tx.inventoryStock.findUnique({
      where: { id },
      include: damageStockInclude,
    });
    if (!stock) throw new NotFoundException('Inventory stock not found');
    const scope = stockScope(stock);
    await this.authorize(tx, actor, scope, code);
    return { stock, scope };
  }

  private async authorize(
    tx: Prisma.TransactionClient,
    actor: string,
    scope: ReturnType<typeof stockScope>,
    code: string,
  ) {
    const grants = await this.auth.grants(
      actor,
      [p.read, code],
      tx,
      scope.companyId,
    );
    if (
      !grants.some(
        (grant) => grant.code === p.read && this.auth.applies(grant, scope),
      )
    )
      throw new NotFoundException('Damage resource not found');
    if (
      !grants.some(
        (grant) => grant.code === code && this.auth.applies(grant, scope),
      )
    )
      throw new ForbiddenException(
        'Insufficient permissions for this damage operation',
      );
  }

  private async report(
    tx: Prisma.TransactionClient,
    actor: string,
    id: string,
    code: string,
  ) {
    const report = await tx.damageReport.findUnique({ where: { id } });
    if (!report) throw new NotFoundException('Damage report not found');
    const subject = await this.stock(tx, actor, report.inventoryStockId, code);
    if (subject.scope.companyId !== report.companyId)
      throw new NotFoundException('Damage report not found');
    return { report, ...subject };
  }

  async create(actor: string, raw: unknown) {
    const body = fields(raw, [
      'stockId',
      'source',
      'quantity',
      'reason',
      'description',
      'inspectionId',
      'requestKey',
    ]);
    const stockId = uuid(body.stockId, 'stockId');
    const source = choice(body.source, 'source', [
      'USABLE',
      'QUARANTINED',
      'DAMAGED',
    ]);
    const amount = quantity(body.quantity);
    const reason = choice(body.reason, 'reason', reasons);
    const description = requiredText(body.description, 'description', 4000);
    const inspectionId = body.inspectionId
      ? uuid(body.inspectionId, 'inspectionId')
      : undefined;
    const requestKey = uuid(body.requestKey, 'requestKey');
    const hash = fingerprint({
      stockId,
      source,
      amount: amount.toString(),
      reason,
      description,
      inspectionId,
    });
    const id = await this.write(async (tx) => {
      const { stock, scope } = await this.stock(tx, actor, stockId, p.report);
      await lockDamageStock(tx, stock);
      const prior = await tx.damageReport.findUnique({
        where: { reportedById_requestKey: { reportedById: actor, requestKey } },
      });
      if (prior) {
        assertReplay(prior.requestFingerprint, hash);
        return prior.id;
      }
      assertLocationAcceptsActivity(stock.location);
      await assertProjectOperations(tx, [scope.projectId], 'initiate');
      if (inspectionId) {
        const inspection = await tx.inventoryInspection.findFirst({
          where: { id: inspectionId, inventoryStockId: stock.id },
        });
        if (!inspection || inspection.status === 'PENDING')
          throw new BadRequestException(
            'Select a recorded inspection for this inventory stock',
          );
      }
      const condition = source === 'DAMAGED' ? 'DAMAGED' : 'QUARANTINED';
      if (source === 'USABLE') requireCapacity(amount, stock.usableQuantity);
      else {
        const historical = await tx.damageReport.count({
          where: {
            inventoryStockId: stock.id,
            sourceCondition: null,
            status: { in: [...active] },
          },
        });
        if (historical)
          throw new ConflictException(
            'Historical open reports need reconciliation before claiming existing affected stock',
          );
        const held = await heldByCondition(tx, stock.id);
        requireCapacity(
          amount,
          stock[affectedField[condition]].minus(held[affectedField[condition]]),
        );
      }
      const report = await tx.damageReport.create({
        data: {
          companyId: scope.companyId,
          inventoryStockId: stock.id,
          reportedById: actor,
          reportedAt: new Date(),
          reportCode: newReportCode(),
          reportedQuantity: amount,
          heldQuantity: amount,
          sourceCondition: condition,
          description,
          reason,
          status: 'REPORTED',
          inspectionId,
          requestKey,
          requestFingerprint: hash,
        },
      });
      await damageEvent(tx, report.id, actor, 'REPORTED', { quantity: amount });
      if (source === 'USABLE') {
        await reconcileDamageReservations(
          tx,
          stock,
          report.id,
          actor,
          stock.usableQuantity.minus(amount),
          this.notifications,
          this.auth,
        );
        const movementIds = await damageMovement(
          tx,
          stock,
          actor,
          report.id,
          amount,
          'usable',
          'quarantined',
        );
        await damageEvent(tx, report.id, actor, 'QUARANTINED', {
          quantity: amount,
          details: { movementIds },
        });
      } else {
        await damageEvent(
          tx,
          report.id,
          actor,
          'EXISTING_AFFECTED_STOCK_LINKED',
          { quantity: amount, details: { condition } },
        );
      }
      await notifyDamage(
        this.notifications,
        tx,
        scope,
        report.id,
        'DAMAGE_REPORT',
        'report',
        [],
      );
      await notifyDamage(
        this.notifications,
        tx,
        scope,
        report.id,
        'DAMAGE_ASSESSMENT_REQUIRED',
        'assess',
        [p.assess],
      );
      await notifyRepeatDamage(this.notifications, tx, report, stock);
      return report.id;
    });
    return this.read.detail(actor, id);
  }

  async linkReceipt(actor: string, id: string) {
    const reportId = await this.write(async (tx) => {
      const receipt = await tx.transferReceipt.findUnique({
        where: { id },
        include: {
          logistics: {
            include: {
              transfer: {
                include: {
                  destinationLocation: { include: locationScopeRelations },
                  transferItems: true,
                },
              },
            },
          },
        },
      });
      const transfer = receipt?.logistics.transfer;
      if (!receipt || !transfer)
        throw new NotFoundException('Damaged receipt not found');
      const scope = inventoryLocationScope(transfer.destinationLocation);
      await this.authorize(tx, actor, scope, p.report);
      const line = transfer.transferItems[0];
      if (
        transfer.companyId !== scope.companyId ||
        transfer.transferItems.length !== 1 ||
        !line ||
        receipt.damagedQuantity.lte(0) ||
        !line.receivedDamagedQuantity.gte(receipt.damagedQuantity)
      )
        throw new ConflictException(
          'Receipt has no verified physical damage to link',
        );
      const stock = await tx.inventoryStock.findUnique({
        where: {
          batchId_locationId: {
            batchId: line.batchId,
            locationId: transfer.destinationLocationId,
          },
        },
        include: damageStockInclude,
      });
      if (!stock)
        throw new ConflictException('Destination stock no longer exists');
      await lockDamageStock(tx, stock);
      const prior = await tx.damageReport.findUnique({
        where: { receiptId: id },
      });
      if (prior) return prior.id;
      await assertProjectOperations(tx, [scope.projectId], 'settle');
      const [held, ambiguous, removals] = await Promise.all([
        heldByCondition(tx, stock.id),
        tx.damageReport.count({
          where: {
            inventoryStockId: stock.id,
            receiptId: null,
            OR: [{ sourceCondition: null }, { sourceCondition: 'DAMAGED' }],
          },
        }),
        tx.stockMovement.count({
          where: {
            batchId: stock.batchId,
            sourceLocationId: stock.locationId,
            createdAt: { gte: receipt.receivedAt },
            OR: [{ condition: 'damaged' }, { condition: null }],
          },
        }),
      ]);
      if (ambiguous || removals)
        throw new ConflictException(
          'Receipt ownership cannot be verified after unrelated damage claims or removals',
        );
      requireCapacity(
        receipt.damagedQuantity,
        stock.damagedQuantity.minus(held.damagedQuantity),
      );
      const report = await createReceiptDamage(
        tx,
        this.notifications,
        stock,
        receipt,
        actor,
      );
      return report.id;
    });
    return this.read.detail(actor, reportId);
  }

  async settings(actor: string, companyId: string, raw: unknown) {
    const body = fields(
      raw,
      ['windowDays', 'repeatCount', 'assessmentHours'],
      true,
    );
    const limits: Record<string, number> = {
      windowDays: 365,
      repeatCount: 100,
      assessmentHours: 8760,
    };
    const settings = Object.fromEntries(
      Object.entries(body).map(([key, value]) => {
        if (
          typeof value !== 'number' ||
          !Number.isInteger(value) ||
          value < (key === 'repeatCount' ? 2 : 1) ||
          value > limits[key]
        )
          throw new BadRequestException(`Invalid ${key}`);
        return [key, value];
      }),
    );
    return this.write(async (tx) => {
      await this.auth.assertPermissions(
        actor,
        [p.read, p.settings],
        { companyId },
        tx,
      );
      return tx.damageAlertSettings.upsert({
        where: { companyId },
        create: { companyId, ...settings },
        update: settings,
      });
    });
  }

  async act(actor: string, id: string, raw: unknown) {
    const candidate =
      raw && typeof raw === 'object' && 'action' in raw
        ? raw.action
        : undefined;
    const action = choice(
      candidate,
      'action',
      Object.keys(actionFields) as DamageAction[],
    );
    const body = fields(raw, ['action', 'requestKey', ...actionFields[action]]);
    const requestKey = uuid(body.requestKey, 'requestKey');
    const hash = fingerprint({ actor, ...body });
    await this.write(async (tx) => {
      const context = await this.report(tx, actor, id, authority[action]);
      await lockDamageStock(tx, context.stock);
      const prior = await tx.damageEvent.findUnique({
        where: { reportId_requestKey: { reportId: id, requestKey } },
      });
      if (prior) return assertReplay(prior.fingerprint, hash);
      const source = open(context.report);
      await assertProjectOperations(tx, [context.scope.projectId], 'settle');
      const event = await applyDamageAction(
        tx,
        this.notifications,
        actor,
        context,
        source,
        action,
        body,
      );
      await tx.damageEvent.update({
        where: { id: event.id },
        data: { requestKey, fingerprint: hash },
      });
    });
    return this.read.detail(actor, id);
  }

  async upload(
    actor: string,
    id: string,
    raw: unknown,
    file?: { buffer: Buffer; originalname: string; mimetype: string },
  ) {
    const body = fields(raw, [
      'requestKey',
      'stage',
      'operationId',
      'description',
    ]);
    const requestKey = uuid(body.requestKey, 'requestKey');
    const stage = choice(body.stage, 'evidence stage', evidenceStages);
    const operationId =
      stage === 'INITIAL' ? undefined : uuid(body.operationId, 'operationId');
    const description = optionalText(body.description, 'description', 1000);
    await this.report(this.db, actor, id, p.evidence);
    const { content, ...image } = this.evidence.prepare(file);
    const hash = fingerprint({
      actor,
      stage,
      operationId,
      description,
      image,
      digest: createHash('sha256').update(content).digest('hex'),
    });
    await this.write(async (tx) => {
      const { report, scope, stock } = await this.report(
        tx,
        actor,
        id,
        p.evidence,
      );
      await lockDamageStock(tx, stock);
      const prior = await tx.damageEvent.findUnique({
        where: { reportId_requestKey: { reportId: id, requestKey } },
      });
      if (prior) return assertReplay(prior.fingerprint, hash);
      open(report);
      await assertProjectOperations(tx, [scope.projectId], 'settle');
      const count = await tx.damageEvidence.count({ where: { reportId: id } });
      if (count >= this.evidence.countLimit)
        throw new ConflictException(
          'This report has reached its evidence limit',
        );
      const metadata: Prisma.DamageEvidenceUncheckedCreateInput = {
        ...image,
        reportId: id,
        uploadedById: actor,
        description,
        stage,
      };
      if (stage === 'INITIAL') await this.authorize(tx, actor, scope, p.report);
      else if (stage === 'ASSESSMENT') {
        await this.authorize(tx, actor, scope, p.assess);
        const assessment = await tx.damageAssessment.findFirst({
          where: { id: operationId, damageReportId: id },
        });
        if (!assessment) throw new NotFoundException('Assessment not found');
        metadata.assessmentId = assessment.id;
      } else if (stage === 'WASTE_COMPLETION') {
        await this.authorize(tx, actor, scope, p.completeWaste);
        const waste = await tx.wasteRecord.findFirst({
          where: { id: operationId, damageAssessment: { damageReportId: id } },
        });
        if (!waste) throw new NotFoundException('Waste operation not found');
        if (waste.status !== 'APPROVED')
          throw new ConflictException(
            'Waste must be approved before adding completion evidence',
          );
        metadata.wasteId = waste.id;
      } else {
        const recovery = await tx.materialRecovery.findFirst({
          where: { id: operationId, damageAssessment: { damageReportId: id } },
        });
        if (!recovery)
          throw new NotFoundException('Recovery operation not found');
        const allowed =
          stage === 'BEFORE_RECOVERY'
            ? ['PROPOSED', 'APPROVED', 'PROCESSING']
            : ['PROCESSING', 'VERIFIED'];
        if (!allowed.includes(recovery.status))
          throw new ConflictException(
            'Recovery is not ready for this evidence stage',
          );
        const code = stage === 'VERIFICATION'
          ? p.verifyRecovery
          : recovery.status === 'PROPOSED'
            ? p.propose
            : p.completeRecovery;
        await this.authorize(tx, actor, scope, code);
        metadata.recoveryId = recovery.id;
      }
      const entry = await this.evidence.write(tx, metadata, content);
      const event = await damageEvent(tx, id, actor, 'EVIDENCE_UPLOADED', {
        operationId,
        details: { evidenceId: entry.id, stage },
      });
      await tx.damageEvent.update({
        where: { id: event.id },
        data: { requestKey, fingerprint: hash },
      });
    });
    return this.read.detail(actor, id);
  }

  async download(actor: string, reportId: string, id: string) {
    return serializable(this.db, async (tx) => {
      await this.report(tx, actor, reportId, p.evidence);
      const metadata = await tx.damageEvidence.findFirst({
        where: { id, reportId },
        select: { id: true, mediaType: true },
      });
      const image = metadata && (await this.evidence.read(tx, metadata.id));
      if (!metadata || !image)
        throw new NotFoundException('Evidence not found');
      return { type: metadata.mediaType, content: image.content };
    });
  }
}
