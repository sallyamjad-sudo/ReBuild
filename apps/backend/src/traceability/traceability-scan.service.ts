import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  AuthorizationService,
  type PermissionScope,
} from '../auth/authorization.service.js';
import type { Prisma, ScanEventResult } from '../generated/prisma/client.js';
import { inventoryLocationScope } from '../inventory-locations/inventory-location-scope.js';
import {
  availability,
  commitments,
  isExpired,
} from '../inventory/inventory-quantities.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { choice, fields, uuid } from '../projects/project-input.js';
import {
  assertLocationAcceptsActivity,
  assertProjectOperation,
  databaseCode,
  serializable,
} from '../projects/project-policy.js';
import { TransferLogisticsService } from '../transfer-logistics/transfer-logistics.service.js';
import {
  allows,
  codeInclude,
  codesWhere,
  codeView,
  describePlace,
  parseIdentifier,
  scanSources,
  scanTypes,
  stockInclude,
  stockWhere,
  tracePermissions as p,
  type Grant,
  type IdentifiedCode,
} from './traceability-policy.js';

type ScanType = (typeof scanTypes)[number];
type Action = { label: string; href: string };
type ScanInput = {
  codeValue: string | null;
  scanType: ScanType;
  source: (typeof scanSources)[number];
  requestKey: string;
  shipmentId?: string;
  locationId?: string;
};
type Context = {
  result: ScanEventResult;
  reason: string;
  message: string;
  code?: IdentifiedCode;
  locationId?: string;
  operationId?: string;
  scope?: PermissionScope;
  actions?: Action[];
  warnings?: string[];
};
const result = (
  result: ScanEventResult,
  reason: string,
  message: string,
): Context => ({ result, reason, message });
const notResolved = () =>
  result(
    'INVALID',
    'UNRESOLVED',
    'Identifier could not be resolved in your scope.',
  );
const startOfDay = (date: Date) => date.toISOString().slice(0, 10);
const storedNoticeTypes = [
  'WRONG_BATCH',
  'WRONG_MATERIAL',
  'WRONG_LOCATION',
  'STOCK_UNUSABLE',
  'REVOKED',
];
const navigationPermissions = [
  'inventory_stock.read',
  'inventory.inspection.count',
  'damage.read',
  'damage.report',
];

function threshold(value: string | undefined, fallback: number) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 2 && parsed <= 20
    ? parsed
    : fallback;
}
export const invalidThreshold = () =>
  threshold(process.env.TRACEABILITY_INVALID_THRESHOLD, 5);
export const revokedThreshold = () =>
  threshold(process.env.TRACEABILITY_REVOKED_THRESHOLD, 3);

function parseScan(raw: unknown): ScanInput {
  const body = fields(raw, [
    'payload',
    'scanType',
    'source',
    'requestKey',
    'shipmentId',
    'locationId',
  ]);
  if (typeof body.payload !== 'string')
    throw new BadRequestException('Provide the scanned text');
  return {
    codeValue: parseIdentifier(body.payload),
    scanType: choice(body.scanType ?? 'LOOKUP', 'scan type', scanTypes),
    source: choice(body.source ?? 'MANUAL', 'scan source', scanSources),
    requestKey: uuid(body.requestKey, 'requestKey'),
    shipmentId:
      body.shipmentId === undefined
        ? undefined
        : uuid(body.shipmentId, 'shipmentId'),
    locationId:
      body.locationId === undefined
        ? undefined
        : uuid(body.locationId, 'locationId'),
  };
}

@Injectable()
export class TraceabilityScanService {
  constructor(
    private readonly db: PrismaService,
    private readonly auth: AuthorizationService,
    private readonly transfers: TransferLogisticsService,
    private readonly notices: NotificationsService,
  ) {}

  async scan(actor: string, raw: unknown) {
    const input = parseScan(raw);
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify({
          code: input.codeValue,
          type: input.scanType,
          location: input.locationId,
          shipment: input.shipmentId,
        }),
      )
      .digest('hex');
    const work = async (tx: Prisma.TransactionClient) => {
      const grants = await this.auth.grants(
        actor,
        [p.read, p.scan, p.passport, ...navigationPermissions],
        tx,
      );
      if (!grants.some((g) => g.code === p.scan))
        throw new ForbiddenException('Scan permission is required');
      const now = new Date();
      const key = {
        scannedById_requestKey: {
          scannedById: actor,
          requestKey: input.requestKey,
        },
      };
      const prior =
        (await tx.scanEvent.findUnique({ where: key })) ??
        (await tx.traceabilityAttempt.findUnique({ where: key }));
      if (prior && prior.fingerprint !== fingerprint)
        throw new ConflictException(
          'Request key already belongs to a different scan',
        );
      const recent = {
        scannedById: actor,
        scannedAt: { gte: new Date(+now - 60_000) },
      };
      if (
        !prior &&
        (await tx.scanEvent.count({ where: recent })) +
          (await tx.traceabilityAttempt.count({ where: recent })) >=
          30
      )
        throw new HttpException('Too many scans. Try again in a minute.', 429);
      const context = await this.resolve(tx, actor, grants, input, now);
      let event = prior;
      if (!event) {
        const common = {
          scannedById: actor,
          fingerprint,
          scannedAt: now,
          source: input.source,
          requestKey: input.requestKey,
          scanType: input.scanType,
          reasonCode: context.reason,
        };
        if (context.code) {
          event = await tx.scanEvent.create({
            data: {
              ...common,
              traceabilityCodeId: context.code.id,
              locationId: context.locationId,
              operationId: context.operationId,
              result: context.result,
            },
          });
          await this.notifyKnown(tx, context, event.id, now);
        } else {
          if (
            (await tx.traceabilityAttempt.count({
              where: {
                scannedById: actor,
                scannedAt: { gte: new Date(+now - 86_400_000) },
              },
            })) >= 300
          )
            throw new HttpException(
              'The unresolved scan limit was reached. Try again later.',
              429,
            );
          const companies = [
            ...new Set(
              grants
                .filter((g) => g.code === p.scan && !g.projectId && !g.siteId)
                .map((g) => g.companyId),
            ),
          ];
          const companyId = companies.length === 1 ? companies[0] : undefined;
          await tx.traceabilityAttempt.deleteMany({
            where: {
              scannedById: actor,
              scannedAt: { lt: new Date(+now - 30 * 86_400_000) },
            },
          });
          event = await tx.traceabilityAttempt.create({
            data: { ...common, companyId },
          });
          if (companyId)
            await this.notifyInvalid(tx, companyId, actor, event.id, now);
        }
      }
      return {
        result: context.result,
        reasonCode: context.reason,
        message: context.message,
        identifier: context.code && codeView(context.code),
        actions: context.actions ?? [],
        warnings: context.warnings ?? [],
        scannedAt: event.scannedAt,
        eventId: event.id,
      };
    };
    try {
      return await serializable(this.db, work);
    } catch (error) {
      if (!databaseCode(error, 'P2002')) throw error;
      return serializable(this.db, work);
    }
  }

  private async resolve(
    tx: Prisma.TransactionClient,
    actor: string,
    grants: Grant[],
    input: ScanInput,
    now: Date,
  ): Promise<Context> {
    if (!input.codeValue)
      return result(
        'INVALID',
        'MALFORMED',
        'Enter a ReBuild traceability identifier.',
      );
    const code = await tx.traceabilityCode.findFirst({
      where: {
        codeValue: input.codeValue,
        ...codesWhere(grants, p.read, p.scan),
      },
      include: codeInclude,
    });
    if (!code) return notResolved();
    const view = codeView(code);
    const stock = code.inventoryStock;
    const companyScope = { companyId: code.companyId };
    const fallback = stock
      ? inventoryLocationScope(stock.location)
      : companyScope;
    const base = { code, scope: fallback, locationId: stock?.locationId };
    if (code.status !== 'ACTIVE')
      return {
        ...base,
        ...result('DENIED', 'REVOKED', 'This identifier has been revoked.'),
      };
    const operational = ['DISPATCH', 'RECEIPT', 'TRANSFER'].includes(
      input.scanType,
    );
    if (operational) return this.shipment(tx, actor, grants, input, code, now);
    if (input.shipmentId)
      return {
        ...base,
        ...result(
          'INVALID',
          'INVALID_CONTEXT',
          'A shipment is only applicable to an operational scan.',
        ),
      };

    const stocks = await tx.inventoryStock.findMany({
      where: {
        AND: [
          stockWhere(grants, p.read, p.scan),
          {
            id: code.inventoryStockId ?? undefined,
            batchId: view.batchId,
            location: { companyId: code.companyId },
            locationId: input.locationId,
          },
        ],
      },
      include: { ...stockInclude, ...commitments },
      orderBy: { id: 'asc' },
    });
    if (input.locationId && !stocks.length)
      return {
        ...base,
        ...result(
          'DENIED',
          'WRONG_LOCATION',
          'The identifier does not match an authorized stock record at that location.',
        ),
      };
    const selected = stocks.length === 1 ? stocks[0] : undefined;
    if (input.scanType !== 'LOOKUP' && !selected)
      return {
        ...base,
        ...result(
          'INVALID',
          'LOCATION_REQUIRED',
          'Choose a specific inventory stock or location for this scan.',
        ),
      };
    const actions: Action[] = [];
    if (
      stock
        ? allows(grants, p.passport, fallback)
        : allows(grants, p.passport, fallback) ||
          stocks.some((row) =>
            allows(grants, p.passport, inventoryLocationScope(row.location)),
          )
    )
      actions.push({
        label: 'Open material passport',
        href: '/traceability?passport=' + view.kind + ':' + view.targetId,
      });
    const warnings: string[] = [];
    for (const row of selected ? [selected] : stocks.slice(0, 20)) {
      const scope = inventoryLocationScope(row.location);
      const place = describePlace(row.location);
      const href = '/inventory?tab=stock&stockId=' + row.id;
      if (allows(grants, 'inventory_stock.read', scope))
        actions.push({ label: 'Inventory · ' + place.name, href });
      try {
        assertLocationAcceptsActivity(row.location);
        if (
          allows(grants, 'damage.read', scope) &&
          allows(grants, 'damage.report', scope)
        ) {
          const project =
            row.location.site?.project ?? row.location.warehouse?.project;
          if (project) assertProjectOperation(project, 'initiate');
          actions.push({
            label: 'Report damage · ' + place.name,
            href: '/damage-waste?stock=' + row.id,
          });
        }
        if (
          allows(grants, 'inventory_stock.read', scope) &&
          allows(grants, 'inventory.inspection.count', scope)
        )
          actions.push({
            label: 'Open inspections · ' + place.name,
            href: '/inventory?tab=inspections&stockId=' + row.id,
          });
      } catch (error) {
        if (!(error instanceof ConflictException)) throw error;
        warnings.push('Location is restricted · ' + place.name);
      }
      if (row.damagedQuantity.gt(0) || row.quarantinedQuantity.gt(0))
        warnings.push('Affected stock is held · ' + place.name);
      if (
        availability(row).freeQuantity.lte(0) ||
        isExpired(row.batch.expiresAt, now) ||
        !row.batch.isActive
      )
        warnings.push('No eligible unallocated stock · ' + place.name);
    }
    return {
      ...base,
      ...result(
        'SUCCESS',
        'IDENTIFIED',
        'Material identity verified for this lookup.',
      ),
      scope: selected ? inventoryLocationScope(selected.location) : fallback,
      locationId: selected?.locationId ?? stock?.locationId,
      actions,
      warnings,
    };
  }

  private async shipment(
    tx: Prisma.TransactionClient,
    actor: string,
    grants: Grant[],
    input: ScanInput,
    code: IdentifiedCode,
    now: Date,
  ): Promise<Context> {
    if (!input.shipmentId)
      return {
        code,
        ...result(
          'INVALID',
          'INVALID_CONTEXT',
          'Select a shipment for this operation.',
        ),
      };
    try {
      const ctx = await this.transfers.traceabilityContext(
        tx,
        actor,
        input.shipmentId,
        input.scanType as 'DISPATCH' | 'RECEIPT' | 'TRANSFER',
      );
      if (
        ctx.scope.companyId !== code.companyId ||
        !allows(grants, p.scan, ctx.scope) ||
        !allows(grants, p.read, ctx.scope)
      )
        return notResolved();
      const locationId = ctx.receiving
        ? ctx.destinationLocationId
        : ctx.sourceLocationId;
      const base = {
        code,
        scope: ctx.scope,
        locationId,
        operationId: input.shipmentId,
      };
      const view = codeView(code);
      if (ctx.materialId !== view.material.id)
        return {
          ...base,
          ...result(
            'DENIED',
            'WRONG_MATERIAL',
            'Scanned material does not match the shipment.',
          ),
        };
      if (ctx.batchId !== view.batchId)
        return {
          ...base,
          ...result(
            'DENIED',
            'WRONG_BATCH',
            'Scanned batch does not match the shipment.',
          ),
        };
      if (
        (input.locationId && input.locationId !== locationId) ||
        (code.inventoryStock &&
          code.inventoryStock.id !== ctx.sourceStockId &&
          (!ctx.receiving ||
            code.inventoryStock.locationId !== ctx.destinationLocationId))
      )
        return {
          ...base,
          ...result(
            'DENIED',
            'WRONG_LOCATION',
            'Scanned stock or location does not match the shipment context.',
          ),
        };
      if (
        !ctx.receiving &&
        code.inventoryStock &&
        code.inventoryStock.usableQuantity.lte(0) &&
        (code.inventoryStock.quarantinedQuantity.gt(0) ||
          code.inventoryStock.damagedQuantity.gt(0))
      )
        return {
          ...base,
          ...result(
            'DENIED',
            'STOCK_UNUSABLE',
            'The scanned stock is held in a nonusable condition.',
          ),
        };
      try {
        await ctx.check(now);
      } catch (error) {
        if (!(error instanceof ConflictException)) throw error;
        const reason = error.message.includes('project')
          ? 'PROJECT_RESTRICTED'
          : 'SHIPMENT_NOT_READY';
        return { ...base, ...result('DENIED', reason, error.message) };
      }
      return {
        ...base,
        ...result(
          'SUCCESS',
          'CONTEXT_VALID',
          'Identifier matches the shipment and current operation context.',
        ),
        actions: [
          {
            label: ctx.receiving
              ? 'Open receipt confirmation'
              : 'Open shipment dispatch',
            href: ctx.href,
          },
        ],
      };
    } catch (error) {
      if (!(
        error instanceof NotFoundException ||
        error instanceof ForbiddenException ||
        error instanceof ConflictException
      ))
        throw error;
      return {
        code,
        ...result(
          'DENIED',
          'SHIPMENT_UNAVAILABLE',
          'The shipment is unavailable for this operation.',
        ),
      };
    }
  }

  private async notifyKnown(
    tx: Prisma.TransactionClient,
    ctx: Context,
    eventId: string,
    now: Date,
  ) {
    if (!ctx.code || !ctx.scope || !storedNoticeTypes.includes(ctx.reason))
      return;
    if (ctx.reason === 'REVOKED') {
      const count = await tx.scanEvent.count({
        where: {
          traceabilityCodeId: ctx.code.id,
          locationId: ctx.locationId ?? null,
          reasonCode: 'REVOKED',
          scannedAt: { gte: new Date(+now - 86_400_000) },
        },
      });
      if (count < revokedThreshold()) return;
    }
    const recipientIds = await this.notices.recipients(
      tx,
      [ctx.scope],
      [p.read, p.alerts],
    );
    await this.notices.enqueue(tx, {
      companyId: ctx.scope.companyId,
      eventType: 'TRACEABILITY_REVIEW',
      eventKey: [
        'trace',
        ctx.reason,
        ctx.code.id,
        ctx.locationId,
        startOfDay(now),
      ].join(':'),
      resourceType: 'TRACE_ALERT',
      resourceId: eventId,
      recipientIds,
    });
  }

  private async notifyInvalid(
    tx: Prisma.TransactionClient,
    companyId: string,
    actor: string,
    id: string,
    now: Date,
  ) {
    const count = await tx.traceabilityAttempt.count({
      where: {
        companyId,
        scannedById: actor,
        scannedAt: { gte: new Date(+now - 86_400_000) },
      },
    });
    if (count < invalidThreshold()) return;
    const recipientIds = await this.notices.recipients(
      tx,
      [{ companyId }],
      [p.read, p.alerts],
    );
    await this.notices.enqueue(tx, {
      companyId,
      eventType: 'TRACEABILITY_REVIEW',
      eventKey: ['trace', 'invalid', actor, startOfDay(now)].join(':'),
      resourceType: 'TRACE_ALERT',
      resourceId: id,
      recipientIds,
    });
  }
}
