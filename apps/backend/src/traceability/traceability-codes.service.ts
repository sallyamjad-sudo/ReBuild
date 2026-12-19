import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { AuthorizationService } from '../auth/authorization.service.js';
import type {
  Prisma,
  TraceabilityCodeCodeType,
} from '../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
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
import { encodeLabel, renderLabel } from './traceability-label.js';
import {
  allows,
  batchWhere,
  codeById,
  codeInclude,
  codeTypes,
  codeView,
  codesWhere,
  describePlace,
  encodeIdentifier,
  kinds,
  reference,
  stockInclude,
  stockWhere,
  subject,
  target,
  tracePermissions as p,
  type Subject,
} from './traceability-policy.js';

export function catalogFilter(raw: Record<string, unknown>) {
  const id = (key: string) =>
    raw[key] === undefined ? undefined : uuid(raw[key], key);
  const search = optionalText(raw.search, 'search', 150);
  const contains = search
    ? { contains: search, mode: 'insensitive' as const }
    : undefined;
  const companyId = id('companyId');
  const projectId = id('projectId');
  const locationId = id('locationId');
  const materialId = id('materialId');
  const location = {
    id: locationId,
    companyId,
    OR: projectId
      ? [{ site: { projectId } }, { warehouse: { projectId } }]
      : undefined,
  } satisfies Prisma.InventoryLocationWhereInput;
  const batch = {
    materialId,
    OR: contains
      ? [
          { batchCode: contains },
          { material: { code: contains } },
          { material: { name: contains } },
        ]
      : undefined,
  } satisfies Prisma.MaterialBatchWhereInput;
  return {
    companyId,
    location,
    batch,
    contains,
    hasLocation: !!(projectId || locationId),
  };
}

@Injectable()
export class TraceabilityCodesService {
  constructor(
    private readonly db: PrismaService,
    private readonly auth: AuthorizationService,
    private readonly notices: NotificationsService,
  ) {}

  private async readGrants(actor: string, companyId?: string) {
    const grants = await this.auth.grants(
      actor,
      Object.values(p),
      this.db,
      companyId,
    );
    if (!grants.some((g) => g.code === p.read))
      throw new ForbiddenException('Traceability read permission is required');
    return grants;
  }

  async targets(actor: string, raw: unknown) {
    const q = fields(raw, [
      'kind',
      'companyId',
      'projectId',
      'locationId',
      'materialId',
      'search',
      'page',
      'pageSize',
    ]);
    const kind =
      q.kind === undefined ? 'STOCK' : choice(q.kind, 'target type', kinds);
    const filter = catalogFilter(q);
    const { page, pageSize, skip } = pagination(q);
    const grants = await this.readGrants(actor, filter.companyId);
    const stock = {
      AND: [
        stockWhere(grants, p.read),
        { location: filter.location, batch: filter.batch },
      ],
    };
    if (kind === 'STOCK') {
      const rows = await this.db.inventoryStock.findMany({
        where: stock,
        include: stockInclude,
        orderBy: [{ batch: { batchCode: 'asc' } }, { id: 'asc' }],
        skip,
        take: pageSize + 1,
      });
      return {
        page,
        hasMore: rows.length > pageSize,
        items: rows.slice(0, pageSize).map((row) => ({
          id: row.id,
          kind,
          batchCode: row.batch.batchCode,
          material: row.batch.material,
          location: describePlace(row.location),
        })),
      };
    }
    const rows = await this.db.materialBatch.findMany({
      where: {
        AND: [
          batchWhere(grants, p.read),
          filter.batch,
          filter.hasLocation ? { inventoryStocks: { some: stock } } : {},
        ],
      },
      include: {
        material: {
          select: { id: true, code: true, name: true, baseUnit: true },
        },
      },
      orderBy: [{ batchCode: 'asc' }, { id: 'asc' }],
      skip,
      take: pageSize + 1,
    });
    return {
      page,
      hasMore: rows.length > pageSize,
      items: rows.slice(0, pageSize).map((row) => ({
        id: row.id,
        kind,
        batchCode: row.batchCode,
        material: row.material,
        location: null,
      })),
    };
  }

  async list(actor: string, raw: unknown) {
    const q = fields(raw, [
      'kind',
      'type',
      'status',
      'companyId',
      'projectId',
      'locationId',
      'materialId',
      'search',
      'page',
      'pageSize',
    ]);
    const filter = catalogFilter(q);
    const grants = await this.readGrants(actor, filter.companyId);
    const { page, pageSize, skip } = pagination(q);
    const kind =
      q.kind === undefined ? undefined : choice(q.kind, 'target type', kinds);
    const material = { materialId: filter.batch.materialId };
    const stock = {
      AND: [
        stockWhere(grants, p.read),
        { location: filter.location, batch: material },
      ],
    };
    const batch = {
      ...material,
      inventoryStocks: filter.hasLocation ? { some: stock } : undefined,
    };
    const rows = await this.db.traceabilityCode.findMany({
      where: {
        AND: [
          codesWhere(grants, p.read),
          {
            OR: [
              ...(kind !== 'STOCK'
                ? [{ materialBatchId: { not: null }, materialBatch: batch }]
                : []),
              ...(kind !== 'BATCH'
                ? [{ inventoryStockId: { not: null }, inventoryStock: stock }]
                : []),
            ],
            companyId: filter.companyId,
            codeType:
              q.type === undefined
                ? undefined
                : choice(q.type, 'code type', codeTypes),
            status:
              q.status === undefined
                ? undefined
                : choice(q.status, 'status', ['ACTIVE', 'REVOKED']),
          },
          filter.contains
            ? {
                OR: [
                  { codeValue: filter.contains },
                  { materialBatch: filter.batch },
                  { inventoryStock: { batch: filter.batch } },
                ],
              }
            : {},
        ],
      },
      include: codeInclude,
      orderBy: [{ generatedAt: 'desc' }, { id: 'desc' }],
      skip,
      take: pageSize + 1,
    });
    return {
      page,
      hasMore: rows.length > pageSize,
      items: rows.slice(0, pageSize).map(codeView),
      capabilities: Object.fromEntries(
        Object.entries(p).map(([key, code]) => [
          key,
          grants.some((grant) => grant.code === code),
        ]),
      ),
    };
  }

  async detail(actor: string, id: string) {
    const grants = await this.readGrants(actor);
    const row = await codeById(this.db, id, grants, p.read);
    const successors = await this.db.traceabilityCode.findMany({
      where: { ...codesWhere(grants, p.read), replacesId: id },
      select: { id: true, codeValue: true, status: true },
    });
    return { ...codeView(row), successors };
  }

  async generate(actor: string, input: unknown) {
    const body = fields(input, ['items']);
    if (
      !Array.isArray(body.items) ||
      !body.items.length ||
      body.items.length > 20
    )
      throw new BadRequestException('Choose 1–20 identifiers');
    const parsed = body.items.map((raw) => {
      const row = fields(raw, ['kind', 'targetId', 'type']);
      return {
        ...subject(row.kind, row.targetId),
        type: choice(row.type, 'code type', codeTypes),
      };
    });
    const entries = [
      ...new Map(
        parsed.map((row) => [`${row.kind}:${row.id}:${row.type}`, row]),
      ).values(),
    ];
    return this.retry(async (tx) => {
      const needed =
        entries.length > 1
          ? [p.read, p.generate, p.bulk]
          : [p.read, p.generate];
      const grants = await this.auth.grants(actor, needed, tx);
      if (needed.some((code) => !grants.some((g) => g.code === code)))
        throw new ForbiddenException('Code generation permission is required');
      const result: ReturnType<typeof codeView>[] = [];
      for (const entry of entries) {
        const selected = await target(tx, grants, entry, needed, true);
        const where = {
          ...reference(entry),
          codeType: entry.type,
          companyId: selected.scope.companyId,
          status: 'ACTIVE' as const,
        };
        const prior = await tx.traceabilityCode.findFirst({
          where,
          include: codeInclude,
        });
        if (prior) {
          result.push(codeView(prior));
          continue;
        }
        result.push(
          codeView(await this.issue(tx, actor, entry, entry.type, selected)),
        );
      }
      return { items: result };
    });
  }

  private async issue(
    tx: Prisma.TransactionClient,
    actor: string,
    input: Subject,
    type: TraceabilityCodeCodeType,
    selected: Awaited<ReturnType<typeof target>>,
    replacesId?: string,
  ) {
    if (
      !selected.batch.isActive ||
      !selected.batch.material.isActive ||
      !selected.batch.material.category.isActive
    )
      throw new ConflictException('This batch or catalog entry is inactive');
    if (selected.stock) assertLocationAcceptsActivity(selected.stock.location);
    await assertProjectOperations(tx, [selected.scope.projectId], 'initiate');
    const row = await tx.traceabilityCode.create({
      data: {
        ...reference(input),
        companyId: selected.scope.companyId,
        codeValue: encodeIdentifier(),
        status: 'ACTIVE',
        codeType: type,
        generatedAt: new Date(),
        issuedById: actor,
        replacesId,
      },
      include: codeInclude,
    });
    await auditProject(tx, {
      ...selected.scope,
      actorUserId: actor,
      entityType: 'TraceabilityCode',
      entityId: row.id,
      action: replacesId ? 'TRACEABILITY_REPLACED' : 'TRACEABILITY_ISSUED',
      after: row,
    });
    return row;
  }

  async change(actor: string, id: string, raw: unknown, replace: boolean) {
    const reason = requiredText(fields(raw, ['reason']).reason, 'reason', 1000);
    return this.retry(async (tx) => {
      const grants = await this.auth.grants(
        actor,
        [p.read, p.manage, p.generate],
        tx,
      );
      const row = await codeById(tx, id, grants, p.read);
      const view = codeView(row);
      const input = subject(view.kind, view.targetId);
      const needed = replace
        ? [p.read, p.manage, p.generate]
        : [p.read, p.manage];
      if (
        needed.some(
          (code) =>
            !grants.some(
              (g) => g.code === code && g.companyId === row.companyId,
            ),
        )
      )
        throw new ForbiddenException(
          'Identifier management permission is required',
        );
      const selected = await target(tx, grants, input, needed, true);
      if (replace) {
        const prior = await tx.traceabilityCode.findUnique({
          where: { replacesId: id },
          include: codeInclude,
        });
        if (prior) return codeView(prior);
      }
      let revoked = row;
      if (row.status === 'ACTIVE') {
        revoked = await tx.traceabilityCode.update({
          where: { id },
          data: {
            status: 'REVOKED',
            revokedAt: new Date(),
            revokedById: actor,
            revokeReason: reason,
          },
          include: codeInclude,
        });
        await auditProject(tx, {
          ...selected.scope,
          actorUserId: actor,
          entityType: 'TraceabilityCode',
          entityId: id,
          action: 'TRACEABILITY_REVOKED',
          before: row,
          after: revoked,
        });
      } else if (!replace) return codeView(revoked);
      let result = revoked;
      if (replace) {
        const active = await tx.traceabilityCode.findFirst({
          where: {
            ...reference(input),
            companyId: row.companyId,
            codeType: row.codeType,
            status: 'ACTIVE',
          },
          select: { id: true },
        });
        if (active)
          throw new ConflictException(
            'The target already has an active identifier of this type',
          );
        result = await this.issue(tx, actor, input, row.codeType, selected, id);
      }
      if (
        selected.stock ||
        allows(grants, p.manage, { companyId: row.companyId })
      ) {
        const recipientIds = await this.notices.recipients(
          tx,
          [selected.scope],
          [p.read, p.alerts],
        );
        await this.notices.enqueue(tx, {
          companyId: row.companyId,
          eventType: replace ? 'TRACEABILITY_REPLACED' : 'TRACEABILITY_REVOKED',
          eventKey: 'traceability:' + id + (replace ? ':replace' : ':revoke'),
          resourceType: 'TRACEABILITY',
          resourceId: result.id,
          recipientIds,
        });
      }
      return codeView(result);
    });
  }

  async label(
    actor: string,
    id: string,
    combined: boolean,
    symbolOnly: boolean,
  ) {
    const grants = await this.readGrants(actor);
    if (!grants.some((g) => g.code === p.print))
      throw new ForbiddenException('Label printing permission is required');
    const row = await codeById(this.db, id, grants, p.read, p.print);
    if (row.status !== 'ACTIVE')
      throw new ConflictException('Only active identifiers may be printed');
    if (symbolOnly) return encodeLabel(row.codeValue, row.codeType);
    const codes = [{ value: row.codeValue, type: row.codeType }];
    if (combined) {
      const pair = await this.db.traceabilityCode.findFirst({
        where: {
          ...codesWhere(grants, p.read, p.print),
          companyId: row.companyId,
          materialBatchId: row.materialBatchId,
          inventoryStockId: row.inventoryStockId,
          codeType: row.codeType === 'QR' ? 'BARCODE' : 'QR',
          status: 'ACTIVE',
        },
      });
      if (!pair)
        throw new ConflictException(
          'Issue both code types for this target to print a combined label',
        );
      codes.push({ value: pair.codeValue, type: pair.codeType });
    }
    return renderLabel(
      codeView(row),
      codes.sort((a, b) => (a.type === b.type ? 0 : a.type === 'QR' ? -1 : 1)),
    );
  }

  private async retry<T>(work: (tx: Prisma.TransactionClient) => Promise<T>) {
    try {
      return await serializable(this.db, work);
    } catch (error) {
      if (!databaseCode(error, 'P2002')) throw error;
      return serializable(this.db, work);
    }
  }
}
