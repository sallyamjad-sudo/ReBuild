import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { AuthorizationService } from '../auth/authorization.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  calendarDate,
  choice,
  dateRange,
  fields,
  optionalText,
  pagination,
} from '../projects/project-input.js';
import { catalogFilter } from './traceability-codes.service.js';
import {
  allows,
  batchWhere,
  codeInclude,
  codesWhere,
  codeView,
  describePlace,
  locationWhere,
  person,
  placeInclude,
  scanTypes,
  stockWhere,
  tracePermissions as p,
  type Grant,
} from './traceability-policy.js';
import {
  invalidThreshold,
  revokedThreshold,
} from './traceability-scan.service.js';

export function readCursor(raw: unknown) {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || raw.length > 110)
    throw new BadRequestException('Invalid history cursor');
  const [time, id, extra] = raw.split('|');
  const date = new Date(time);
  if (
    extra !== undefined ||
    !id ||
    !/^(?:[A-Z]:)?[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id) ||
    !Number.isFinite(+date)
  )
    throw new BadRequestException('Invalid history cursor');
  return { date, id };
}

function scanCursor(raw: unknown) {
  const cursor = readCursor(raw);
  if (cursor?.id.includes(':'))
    throw new BadRequestException('Invalid scan history cursor');
  return cursor
    ? {
        OR: [
          { scannedAt: { lt: cursor.date } },
          { scannedAt: cursor.date, id: { lt: cursor.id } },
        ],
      }
    : {};
}
export function compareHistory(
  a: { id: string; at: Date },
  b: { id: string; at: Date },
) {
  return +b.at - +a.at || b.id.localeCompare(a.id);
}
function scanScope(grants: Grant[], code: string): Prisma.ScanEventWhereInput {
  const companies = [
    ...new Set(grants.filter((g) => g.code === code).map((g) => g.companyId)),
  ];
  const global = companies.filter(
    (companyId) =>
      allows(grants, code, { companyId }) &&
      allows(grants, p.read, { companyId }),
  );
  return {
    AND: [
      { traceabilityCode: codesWhere(grants, p.read) },
      {
        OR: [
          { location: locationWhere(grants, p.read, code) },
          { locationId: null, traceabilityCode: { companyId: { in: global } } },
        ],
      },
    ],
  };
}
const dates = (raw: Record<string, unknown>) => {
  const from =
    raw.from === undefined ? undefined : calendarDate(raw.from, 'from');
  const to = raw.to === undefined ? undefined : calendarDate(raw.to, 'to');
  dateRange(from, to);
  if (to) to.setUTCDate(to.getUTCDate() + 1);
  return { gte: from, lt: to };
};
const ids = ['companyId', 'projectId', 'locationId', 'materialId'] as const;
const knownAlerts = [
  'REVOKED',
  'WRONG_BATCH',
  'WRONG_MATERIAL',
  'WRONG_LOCATION',
  'STOCK_UNUSABLE',
];
const names: Record<string, string> = {
  REVOKED: 'Repeated scans of a revoked identifier',
  WRONG_BATCH: 'Shipment batch mismatch',
  WRONG_MATERIAL: 'Shipment material mismatch',
  WRONG_LOCATION: 'Location mismatch',
  STOCK_UNUSABLE: 'Nonusable stock selected',
  UNRESOLVED: 'Repeated unresolved scans',
};

@Injectable()
export class TraceabilityHistoryService {
  constructor(
    private readonly db: PrismaService,
    private readonly auth: AuthorizationService,
  ) {}

  async history(actor: string, raw: unknown) {
    const q = fields(raw, [
      ...ids,
      'from',
      'to',
      'scanType',
      'result',
      'search',
      'pageSize',
      'cursor',
    ]);
    const f = catalogFilter(q);
    const grants = await this.auth.grants(
      actor,
      [p.read, p.history],
      this.db,
      f.companyId,
    );
    if (!grants.some((g) => g.code === p.history))
      throw new ForbiddenException('Scan history permission is required');
    return this.scanRows(actor, q, f, grants, dates(q));
  }

  private async scanRows(
    actor: string,
    q: Record<string, unknown>,
    f: ReturnType<typeof catalogFilter>,
    grants: Grant[],
    scannedAt: ReturnType<typeof dates>,
    kind?: 'STOCK' | 'BATCH',
  ) {
    const { pageSize } = pagination(q);
    const cursor = scanCursor(q.cursor);
    const scanType =
      q.scanType === undefined
        ? undefined
        : choice(q.scanType, 'scan type', scanTypes);
    const scanResult =
      q.result === undefined
        ? undefined
        : choice(q.result, 'scan result', ['SUCCESS', 'INVALID', 'DENIED']);
    const search = optionalText(q.search, 'search', 150);
    const where: Prisma.ScanEventWhereInput = {
      AND: [
        scanScope(grants, p.history),
        cursor,
        kind === 'BATCH'
          ? { traceabilityCode: { materialBatchId: { not: null } } }
          : kind === 'STOCK'
            ? { traceabilityCode: { inventoryStockId: { not: null } } }
            : {},
      ],
      scannedAt,
      scanType,
      result: scanResult,
      location: f.hasLocation ? f.location : undefined,
      traceabilityCode:
        f.contains || f.batch.materialId
          ? {
              OR: [
                ...(search && !f.batch.materialId
                  ? [{ codeValue: f.contains }]
                  : []),
                { materialBatch: f.batch },
                { inventoryStock: { batch: f.batch } },
              ],
            }
          : undefined,
    };
    const [known, unknown] = await Promise.all([
      this.db.scanEvent.findMany({
        where,
        include: {
          traceabilityCode: { include: codeInclude },
          scannedBy: { select: person },
          location: { include: placeInclude },
        },
        orderBy: [{ scannedAt: 'desc' }, { id: 'desc' }],
        take: pageSize + 1,
      }),
      f.hasLocation ||
      f.batch.materialId ||
      kind ||
      search ||
      (scanResult && scanResult !== 'INVALID')
        ? []
        : this.db.traceabilityAttempt.findMany({
            where: {
              AND: [cursor],
              scannedAt,
              scanType,
              OR: [
                { scannedById: actor, companyId: f.companyId },
                { companyId: { in: this.companyGrants(grants, p.history) } },
              ],
            },
            include: { scannedBy: { select: person } },
            orderBy: [{ scannedAt: 'desc' }, { id: 'desc' }],
            take: pageSize + 1,
          }),
    ]);
    const rows = [
      ...known.map((row) => ({
        id: row.id,
        at: row.scannedAt,
        actor: row.scannedBy,
        scanType: row.scanType,
        result: row.result,
        source: row.source,
        reasonCode: row.reasonCode,
        identifier: codeView(row.traceabilityCode),
        operationId: row.operationId,
        location: row.location ? describePlace(row.location) : null,
      })),
      ...unknown.map((row) => ({
        id: row.id,
        at: row.scannedAt,
        actor: row.scannedBy,
        scanType: row.scanType,
        result: 'INVALID',
        source: row.source,
        reasonCode: row.reasonCode,
        identifier: null,
        operationId: null,
        location: null,
      })),
    ].sort(compareHistory);
    const items = rows.slice(0, pageSize);
    const last = items.at(-1);
    return {
      items,
      next:
        rows.length > pageSize && last
          ? last.at.toISOString() + '|' + last.id
          : null,
    };
  }

  async dashboard(actor: string, raw: unknown) {
    const q = fields(raw, [...ids, 'from', 'to', 'kind']);
    const f = catalogFilter(q);
    const scannedAt = dates(q);
    scannedAt.gte ??= new Date(Date.now() - 30 * 86_400_000);
    const grants = await this.auth.grants(
      actor,
      Object.values(p),
      this.db,
      f.companyId,
    );
    if (!grants.some((g) => g.code === p.read))
      throw new ForbiddenException('Traceability read permission is required');
    const kind =
      q.kind === undefined
        ? undefined
        : choice(q.kind, 'target type', ['BATCH', 'STOCK']);
    const stock = {
      AND: [
        stockWhere(grants, p.read),
        { batch: f.batch, location: f.location },
      ],
    };
    const batch = {
      AND: [
        batchWhere(grants, p.read),
        f.batch,
        f.hasLocation ? { inventoryStocks: { some: stock } } : {},
      ],
    };
    const codeFilter: Prisma.TraceabilityCodeWhereInput = {
      AND: [
        codesWhere(grants, p.read),
        {
          OR: [
            ...(kind !== 'STOCK' ? [{ materialBatch: batch }] : []),
            ...(kind !== 'BATCH' ? [{ inventoryStock: stock }] : []),
          ],
        },
      ],
    };
    const [
      statuses,
      totalBatches,
      totalStocks,
      coveredBatches,
      coveredStocks,
      scans,
      unknown,
      alerts,
      recent,
    ] = await Promise.all([
      this.db.traceabilityCode.groupBy({
        by: ['codeType', 'status'],
        where: codeFilter,
        _count: { _all: true },
      }),
      this.db.materialBatch.count({ where: batch }),
      this.db.inventoryStock.count({ where: stock }),
      this.db.materialBatch.count({
        where: {
          AND: [
            batch,
            {
              traceabilityCodes: { some: { status: 'ACTIVE', ...codeFilter } },
            },
          ],
        },
      }),
      this.db.inventoryStock.count({
        where: {
          AND: [
            stock,
            {
              traceabilityCodes: { some: { status: 'ACTIVE', ...codeFilter } },
            },
          ],
        },
      }),
      this.db.scanEvent.groupBy({
        by: ['result'],
        where: {
          AND: [scanScope(grants, p.history)],
          scannedAt,
          traceabilityCode: codeFilter,
          location: f.hasLocation ? f.location : undefined,
        },
        _count: { _all: true },
      }),
      f.hasLocation ||
      f.batch.materialId ||
      kind ||
      !grants.some((g) => g.code === p.history)
        ? 0
        : this.db.traceabilityAttempt.count({
            where: {
              scannedAt,
              OR: [
                { scannedById: actor, companyId: f.companyId },
                { companyId: { in: this.companyGrants(grants, p.history) } },
              ],
            },
          }),
      this.alerts(
        grants,
        codeFilter,
        f.hasLocation ? f.location : undefined,
        !f.hasLocation && !f.batch.materialId && !kind,
      ),
      grants.some((g) => g.code === p.history)
        ? this.scanRows(actor, { pageSize: '5' }, f, grants, scannedAt, kind)
        : { items: [] },
    ]);
    const count = (codeType: string, status: string) =>
      statuses.find((row) => row.codeType === codeType && row.status === status)
        ?._count._all ?? 0;
    const scanCount = (type: string) =>
      scans.find((row) => row.result === type)?._count._all ?? 0;
    const success = scanCount('SUCCESS'),
      invalid = scanCount('INVALID') + unknown,
      denied = scanCount('DENIED');
    const attempts = success + invalid + denied;
    return {
      activeQr: count('QR', 'ACTIVE'),
      activeBarcodes: count('BARCODE', 'ACTIVE'),
      revoked: count('QR', 'REVOKED') + count('BARCODE', 'REVOKED'),
      batches: { covered: coveredBatches, total: totalBatches },
      stocks: { covered: coveredStocks, total: totalStocks },
      scans: {
        success,
        invalid,
        denied,
        successRate: attempts ? (success / attempts) * 100 : null,
      },
      alerts,
      recent: recent.items,
      capabilities: Object.fromEntries(
        Object.entries(p).map(([key, code]) => [
          key,
          grants.some((grant) => grant.code === code),
        ]),
      ),
    };
  }

  private companyGrants(grants: Grant[], code: string) {
    return [
      ...new Set(
        grants
          .filter(
            (g) =>
              g.code === code &&
              !g.siteId &&
              !g.projectId &&
              allows(grants, p.read, { companyId: g.companyId }),
          )
          .map((g) => g.companyId),
      ),
    ];
  }

  private async alerts(
    grants: Grant[],
    filter: Prisma.TraceabilityCodeWhereInput,
    location: Prisma.InventoryLocationWhereInput | undefined,
    includeUnknown: boolean,
  ) {
    if (!grants.some((g) => g.code === p.alerts)) return [];
    const scannedAt = { gte: new Date(Date.now() - 86_400_000) };
    const [known, unknown] = await Promise.all([
      this.db.scanEvent.groupBy({
        by: ['reasonCode', 'traceabilityCodeId', 'locationId'],
        where: {
          AND: [scanScope(grants, p.alerts)],
          scannedAt,
          reasonCode: { in: knownAlerts },
          traceabilityCode: filter,
          location,
        },
        _count: { _all: true },
        _max: { scannedAt: true },
        orderBy: { _max: { scannedAt: 'desc' } },
        take: 100,
      }),
      includeUnknown
        ? this.db.traceabilityAttempt.groupBy({
            by: ['companyId', 'scannedById'],
            where: {
              scannedAt,
              companyId: { in: this.companyGrants(grants, p.alerts) },
            },
            _count: { _all: true },
            _max: { scannedAt: true },
            orderBy: { _max: { scannedAt: 'desc' } },
            take: 50,
          })
        : [],
    ]);
    const flagged = known.filter(
      (row) =>
        row._count._all >=
        (row.reasonCode === 'REVOKED' ? revokedThreshold() : 1),
    );
    const [identifiers, locations] = await Promise.all([
      this.db.traceabilityCode.findMany({
        where: { id: { in: flagged.map((row) => row.traceabilityCodeId) } },
        include: codeInclude,
      }),
      this.db.inventoryLocation.findMany({
        where: {
          id: {
            in: flagged.flatMap((row) =>
              row.locationId ? [row.locationId] : [],
            ),
          },
        },
        include: placeInclude,
      }),
    ]);
    const codeNames = new Map(
      identifiers.map((row) => [row.id, codeView(row).material.name]),
    );
    const placeNames = new Map(
      locations.map((row) => [row.id, describePlace(row).name]),
    );
    return [
      ...flagged.map((row) => {
        const reason = row.reasonCode ?? '';
        const threshold = reason === 'REVOKED' ? revokedThreshold() : 1;
        return {
          id: [reason, row.traceabilityCodeId, row.locationId].join(':'),
          label: names[reason],
          count: row._count._all,
          type: reason,
          severity: 'REVIEW',
          material: codeNames.get(row.traceabilityCodeId),
          location: row.locationId ? placeNames.get(row.locationId) : undefined,
          threshold,
          at: row._max.scannedAt,
          href: '/traceability?identifier=' + row.traceabilityCodeId,
          review:
            reason === 'REVOKED'
              ? 'Check for retired labels in circulation.'
              : 'Review the scanned identifier and the intended operation.',
        };
      }),
      ...unknown.flatMap((row) =>
        row._count._all < invalidThreshold()
          ? []
          : [
              {
                id: 'invalid:' + row.companyId + ':' + row.scannedById,
                label: names.UNRESOLVED,
                count: row._count._all,
                type: 'UNRESOLVED',
                severity: 'REVIEW',
                review: 'Check label legibility, format and scanner input.',
                material: undefined,
                location: undefined,
                threshold: invalidThreshold(),
                at: row._max.scannedAt,
                href: '/traceability?tab=history',
              },
            ],
      ),
    ].sort(
      (first, second) =>
        +(second.at ?? 0) - +(first.at ?? 0) ||
        first.id.localeCompare(second.id),
    );
  }
}
