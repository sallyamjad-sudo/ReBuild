import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuthorizationService } from '../auth/authorization.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { stockLocationFilters } from '../inventory-locations/inventory-location-scope.js';
import {
  availability,
  stockBalances,
  sum,
  zero,
} from '../inventory/inventory-quantities.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  choice,
  dateRange,
  fields,
  optionalDate,
  optionalText,
  pagination,
  uuid,
} from '../projects/project-input.js';
import { locationAcceptsActivity } from '../projects/project-policy.js';
import {
  actorName,
  assessmentCapacity,
  comparisonEligibilityIsCurrent,
  damagePermissions as p,
  defaults,
  options,
  type Outcome,
  reasons,
  reportStatuses,
  technicalExclusion,
} from './damage-rules.js';
import {
  damageStockInclude,
  heldByCondition,
  stockScope,
} from './damage-stock.js';

export const assessmentInclude = {
  assessedBy: { select: actorName },
  materialRecoverys: {
    include: {
      approvedBy: { select: actorName },
      verifiedBy: { select: actorName },
      completedBy: { select: actorName },
    },
    orderBy: { createdAt: 'asc' },
  },
  wasteRecords: {
    include: {
      approvalRequest: {
        select: { id: true, status: true, executionStatus: true },
      },
      completedBy: { select: actorName },
    },
    orderBy: { createdAt: 'asc' },
  },
  decisionRuns: { orderBy: { createdAt: 'desc' }, take: 10 },
} satisfies Prisma.DamageAssessmentInclude;

const reportInclude = {
  inventoryStock: { include: damageStockInclude },
  reportedBy: { select: actorName },
  receipt: { select: { id: true, transferId: true } },
  damageAssessments: {
    include: assessmentInclude,
    orderBy: { assessedAt: 'asc' },
  },
} satisfies Prisma.DamageReportInclude;

const overviewInclude = {
  inventoryStock: reportInclude.inventoryStock,
  reportedBy: reportInclude.reportedBy,
  receipt: reportInclude.receipt,
  damageAssessments: {
    select: {
      assessedQuantity: true,
      condition: true,
      permittedOperations: true,
      reuseCleared: true,
      restrictions: true,
      alternativeApplication: true,
      materialRecoverys: {
        select: {
          recoveryType: true,
          status: true,
          quantity: true,
          verifiedQuantity: true,
          actualCost: true,
          currency: true,
        },
      },
      wasteRecords: {
        select: {
          wasteType: true,
          status: true,
          quantity: true,
          actualCost: true,
          actualProceeds: true,
          currency: true,
        },
      },
      decisionRuns: {
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: { result: true, currency: true },
      },
    },
  },
} satisfies Prisma.DamageReportInclude;

type Report = Prisma.DamageReportGetPayload<{
  include: typeof overviewInclude;
}>;
type Grant = Awaited<ReturnType<AuthorizationService['grants']>>[number];

function locationName(stock: Report['inventoryStock']) {
  return (
    stock.location.site?.name ??
    stock.location.warehouse?.name ??
    'Inventory location'
  );
}
function completed(report: Report) {
  return report.damageAssessments.flatMap((row) => [
    ...row.materialRecoverys
      .filter((outcome) => outcome.status === 'COMPLETED')
      .map((outcome) => ({
        kind: outcome.recoveryType,
        quantity: outcome.verifiedQuantity ?? outcome.quantity,
        actualCost: outcome.actualCost,
        proceeds: null,
        currency: outcome.currency,
      })),
    ...row.wasteRecords
      .filter((outcome) => outcome.status === 'COMPLETED')
      .map((outcome) => ({
        kind: outcome.wasteType,
        quantity: outcome.quantity,
        actualCost: outcome.actualCost,
        proceeds: outcome.actualProceeds,
        currency: outcome.currency,
      })),
  ]);
}

function summary(report: Report, projectName?: string) {
  const outcomes = completed(report);
  const stock = report.inventoryStock;
  return {
    id: report.id,
    code: report.reportCode ?? 'DMG-' + report.id.slice(0, 8).toUpperCase(),
    companyId: report.companyId,
    inventoryStockId: report.inventoryStockId,
    locationId: stock.locationId,
    locationName: locationName(stock),
    projectId: stockScope(stock).projectId,
    projectName: projectName ?? 'Company warehouse',
    batchId: stock.batchId,
    batchCode: stock.batch.batchCode,
    materialId: stock.batch.materialId,
    material: stock.batch.material.name,
    materialCode: stock.batch.material.code,
    unit: stock.batch.material.baseUnit,
    reason: report.reason,
    description: report.description,
    status: report.status,
    reportedAt: report.reportedAt,
    reportedBy: report.reportedBy,
    reportedQuantity: report.reportedQuantity,
    assessedQuantity: sum(
      report.damageAssessments.map((row) => row.assessedQuantity),
    ),
    heldQuantity: report.heldQuantity,
    sourceCondition: report.sourceCondition,
    remaining:
      report.status === 'CANCELLED'
        ? zero
        : report.reportedQuantity.minus(
            sum(outcomes.map((row) => row.quantity)),
          ),
    receipt: report.receipt,
    inspectionId: report.inspectionId,
    managed: report.sourceCondition !== null,
  };
}

export function operationalMetrics(rows: Report[]) {
  const units = new Map<
    string,
    {
      reported: Prisma.Decimal[];
      quarantined: Prisma.Decimal[];
      damaged: Prisma.Decimal[];
      remaining: Prisma.Decimal[];
      recovered: Prisma.Decimal[];
      restricted: Prisma.Decimal[];
      recycled: Prisma.Decimal[];
      disposed: Prisma.Decimal[];
    }
  >();
  const finances = new Map<
    string,
    {
      recoveryCosts: Prisma.Decimal[];
      wasteCosts: Prisma.Decimal[];
      proceeds: Prisma.Decimal[];
      estimatedNet: Prisma.Decimal[];
    }
  >();
  const financialTotals = (currency: string) => {
    const current = finances.get(currency) ?? {
      recoveryCosts: [],
      wasteCosts: [],
      proceeds: [],
      estimatedNet: [],
    };
    finances.set(currency, current);
    return current;
  };
  let open = 0;
  let awaiting = 0;
  for (const report of rows) {
    if (report.status === 'CANCELLED') continue;
    const unit = report.inventoryStock.batch.material.baseUnit;
    const totals = units.get(unit) ?? {
      reported: [],
      quarantined: [],
      damaged: [],
      remaining: [],
      recovered: [],
      restricted: [],
      recycled: [],
      disposed: [],
    };
    units.set(unit, totals);
    const outcomes = completed(report);
    totals.reported.push(report.reportedQuantity);
    if (report.status !== 'RESOLVED') {
      open++;
      if (
        sum(report.damageAssessments.map((row) => row.assessedQuantity)).lt(
          report.reportedQuantity,
        )
      )
        awaiting++;
      if (report.heldQuantity && report.sourceCondition)
        totals[
          report.sourceCondition === 'DAMAGED' ? 'damaged' : 'quarantined'
        ].push(report.heldQuantity);
      totals.remaining.push(
        report.reportedQuantity.minus(sum(outcomes.map((row) => row.quantity))),
      );
    }
    for (const outcome of outcomes) {
      const waste = outcome.kind === 'RECYCLING' || outcome.kind === 'DISPOSAL';
      totals[
        outcome.kind === 'ALTERNATIVE_USE'
          ? 'restricted'
          : outcome.kind === 'RECYCLING'
            ? 'recycled'
            : outcome.kind === 'DISPOSAL'
              ? 'disposed'
              : 'recovered'
      ].push(outcome.quantity);
      if (!outcome.currency) continue;
      const financial = financialTotals(outcome.currency);
      if (outcome.actualCost)
        financial[waste ? 'wasteCosts' : 'recoveryCosts'].push(
          outcome.actualCost,
        );
      if (outcome.proceeds) financial.proceeds.push(outcome.proceeds);
    }
    for (const assessment of report.damageAssessments) {
      const run = assessment.decisionRuns[0];
      if (
        !run ||
        !comparisonEligibilityIsCurrent(run.result, (option) =>
          technicalExclusion(option, assessment, report.inventoryStock.batch),
        )
      )
        continue;
      const result = run.result as {
        recommended?: string[];
        options?: { option: string; net: string | null }[];
      };
      const recommendation = result.options?.find((option) =>
        result.recommended?.includes(option.option),
      );
      if (recommendation?.net)
        financialTotals(run.currency).estimatedNet.push(
          new Prisma.Decimal(recommendation.net),
        );
    }
  }
  return {
    open,
    awaiting,
    units: [...units].map(([unit, totals]) => {
      const recovered = sum(totals.recovered),
        restricted = sum(totals.restricted);
      const recycled = sum(totals.recycled),
        disposed = sum(totals.disposed);
      const processed = sum([recovered, restricted, recycled, disposed]);
      return {
        unit,
        recovered,
        restricted,
        recycled,
        disposed,
        reported: sum(totals.reported),
        quarantined: sum(totals.quarantined),
        damaged: sum(totals.damaged),
        remaining: sum(totals.remaining),
        diversion: processed.isZero()
          ? null
          : recovered.plus(recycled).times(100).div(processed).toFixed(2),
      };
    }),
    finances: [...finances].map(([currency, totals]) => ({
      currency,
      ...Object.fromEntries(
        Object.entries(totals).map(([name, values]) => [
          name,
          values.length ? sum(values) : null,
        ]),
      ),
    })),
  };
}

type Settings = typeof defaults;
export function buildDamageAlerts(
  rows: Report[],
  settings: ReadonlyMap<string, Settings>,
  now: Date,
  impacted: ReadonlySet<string>,
) {
  const groups = new Map<string, Report[]>();
  const alerts = [];
  for (const row of rows) {
    if (row.status === 'CANCELLED') continue;
    const config = settings.get(row.companyId) ?? defaults;
    const scope = stockScope(row.inventoryStock);
    const stock = row.inventoryStock;
    const age = (now.getTime() - row.reportedAt.getTime()) / 3_600_000;
    const supporting = [{ id: row.id, code: summary(row).code }];
    if (
      row.status !== 'RESOLVED' &&
      age >= config.assessmentHours &&
      sum(row.damageAssessments.map((item) => item.assessedQuantity)).lt(
        row.reportedQuantity,
      )
    )
      alerts.push({
        id: row.id + ':late',
        type: 'Assessment overdue',
        severity: 'High',
        observed: Math.floor(age),
        threshold: config.assessmentHours,
        window: 'Hours since reporting',
        subject: stock.batch.material.name,
        explanation:
          'Some affected material still needs a technical assessment.',
        action: 'Schedule an assessment',
        supporting,
      });
    if (impacted.has(row.id))
      alerts.push({
        id: row.id + ':hold',
        type: 'Reservation impact',
        severity: 'High',
        observed: 1,
        threshold: 1,
        window: 'Per case',
        subject: stock.batch.material.name,
        explanation: 'Damage reduced or released at least one reservation.',
        action: 'Review the affected demand and rerun matching',
        supporting,
      });
    if (
      row.damageAssessments.some(
        (item) =>
          item.materialRecoverys.some(
            (outcome) => outcome.status === 'PROCESSING',
          ) ||
          item.wasteRecords.some(
            (outcome) => outcome.status === 'PENDING_APPROVAL',
          ),
      )
    )
      alerts.push({
        id: row.id + ':operation',
        type: 'Outcome awaiting action',
        severity: 'Review',
        observed: 1,
        threshold: 1,
        window: 'Current state',
        subject: stock.batch.material.name,
        explanation:
          'An outcome is waiting for a workflow decision or technical verification.',
        action: 'Review recovery and waste operations',
        supporting,
      });
    if (age > config.windowDays * 24 || age < 0) continue;
    for (const key of [
      [
        scope.companyId,
        stock.batch.materialId,
        stock.locationId,
        'location',
      ].join(':'),
      [scope.companyId, stock.batchId, 'batch'].join(':'),
    ]) {
      const group = groups.get(key) ?? [];
      group.push(row);
      groups.set(key, group);
    }
  }
  for (const [id, group] of groups) {
    const first = group[0];
    const config = settings.get(first.companyId) ?? defaults;
    if (group.length < config.repeatCount) continue;
    const batch = id.endsWith(':batch');
    alerts.push({
      id,
      type: batch ? 'Repeated batch damage' : 'Repeated location damage',
      severity: 'Review',
      observed: group.length,
      threshold: config.repeatCount,
      window: `${config.windowDays} days`,
      subject: batch
        ? first.inventoryStock.batch.batchCode
        : locationName(first.inventoryStock),
      explanation: 'The report count reached the configured threshold.',
      action: 'Review handling and storage practices',
      supporting: group
        .slice(0, 20)
        .map((row) => ({ id: row.id, code: summary(row).code })),
    });
  }
  return alerts;
}

@Injectable()
export class DamageReadService {
  constructor(
    private readonly db: PrismaService,
    private readonly auth: AuthorizationService,
  ) {}

  private scopeWhere(grants: Grant[]): Prisma.DamageReportWhereInput {
    return {
      OR: grants.map((grant) => ({
        companyId: grant.companyId,
        inventoryStock: {
          location: { OR: stockLocationFilters([grant]) },
          batch: {
            AND: [
              {
                OR: [
                  { ownerCompanyId: null },
                  { ownerCompanyId: grant.companyId },
                ],
              },
              {
                OR: [
                  { supplierId: null },
                  { supplier: { companyId: grant.companyId } },
                ],
              },
            ],
          },
        },
      })),
    };
  }

  private async projects(ids: (string | undefined)[]) {
    const records = await this.db.project.findMany({
      where: {
        id: { in: [...new Set(ids.filter((id): id is string => !!id))] },
      },
      select: { id: true, name: true },
    });
    return new Map(records.map((row) => [row.id, row.name]));
  }

  async list(actor: string, raw: unknown) {
    const query = fields(raw, [
      'companyId',
      'projectId',
      'locationId',
      'materialId',
      'batchId',
      'reason',
      'status',
      'from',
      'to',
      'search',
      'page',
      'pageSize',
      'queue',
    ]);
    const id = (key: string) =>
      query[key] === undefined ? undefined : uuid(query[key], key);
    const grants = await this.auth.grants(actor, Object.values(p));
    const readers = grants.filter(
      (grant) =>
        grant.code === p.read &&
        (!query.companyId || grant.companyId === id('companyId')),
    );
    if (!readers.length)
      throw new ForbiddenException('Damage read permission is required');
    const { page, pageSize, skip } = pagination(query);
    const start = optionalDate(query.from, 'from'),
      end = optionalDate(query.to, 'to');
    dateRange(start, end);
    if (end) end.setUTCDate(end.getUTCDate() + 1);
    const projectId = id('projectId');
    const materialId = id('materialId'),
      batchId = id('batchId'),
      locationId = id('locationId');
    const search = optionalText(query.search, 'search', 150);
    const contains = search
      ? { contains: search, mode: 'insensitive' as const }
      : undefined;
    const queues: Record<string, Prisma.DamageReportWhereInput> = {
      assessments: { status: { in: ['REPORTED', 'UNDER_INSPECTION'] } },
      recovery: {
        damageAssessments: { some: { materialRecoverys: { some: {} } } },
      },
      waste: { damageAssessments: { some: { wasteRecords: { some: {} } } } },
      history: { status: { in: ['RESOLVED', 'CANCELLED'] } },
    };
    const queue =
      query.queue === undefined
        ? {}
        : queues[choice(query.queue, 'queue', Object.keys(queues))];
    const where: Prisma.DamageReportWhereInput = {
      AND: [
        this.scopeWhere(readers),
        queue,
        {
          reportedAt: { gte: start ?? undefined, lt: end ?? undefined },
          reason:
            query.reason === undefined
              ? undefined
              : choice(query.reason, 'reason', reasons),
          status:
            query.status === undefined
              ? undefined
              : choice(query.status, 'status', reportStatuses),
          inventoryStock: {
            locationId,
            batchId,
            batch: { materialId },
            location: projectId
              ? { OR: [{ site: { projectId } }, { warehouse: { projectId } }] }
              : undefined,
          },
          OR: contains
            ? [
                { inventoryStock: { batch: { material: { name: contains } } } },
                { inventoryStock: { batch: { material: { code: contains } } } },
                { inventoryStock: { batch: { batchCode: contains } } },
                { reportCode: contains },
                { description: contains },
                ...(/^(?:DMG-)?[a-f0-9]{32}$/i.test(search ?? '')
                  ? [
                      {
                        id: (search ?? '')
                          .replace(/^DMG-/i, '')
                          .replace(
                            /^(........)(....)(....)(....)(............)$/,
                            '$1-$2-$3-$4-$5',
                          ),
                      },
                    ]
                  : []),
              ]
            : undefined,
        },
      ],
    };
    const [rows, configs] = await Promise.all([
      this.db.damageReport.findMany({
        where,
        include: overviewInclude,
        orderBy: [{ reportedAt: 'desc' }, { id: 'desc' }],
      }),
      this.db.damageAlertSettings.findMany({
        where: { companyId: { in: readers.map((grant) => grant.companyId) } },
      }),
    ]);
    const pageRows = rows.slice(skip, skip + pageSize);
    const [projects, impacts, thumbnails] = await Promise.all([
      this.projects(
        pageRows.map((row) => stockScope(row.inventoryStock).projectId),
      ),
      this.db.damageReservationImpact.findMany({
        where: { report: where },
        distinct: ['reportId'],
        select: { reportId: true },
      }),
      this.db.damageEvidence.findMany({
        where: {
          stage: 'INITIAL',
          reportId: {
            in: pageRows
              .filter((row) => {
                const scope = stockScope(row.inventoryStock);
                return grants.some(
                  (grant) =>
                    grant.code === p.evidence &&
                    this.auth.applies(grant, scope),
                );
              })
              .map((row) => row.id),
          },
        },
        include: { uploadedBy: { select: actorName } },
        orderBy: [{ uploadedAt: 'asc' }, { id: 'asc' }],
        distinct: ['reportId'],
      }),
    ]);
    const thumbnailsByReport = new Map(
      thumbnails.map((image) => [image.reportId, image]),
    );
    return {
      page,
      pageSize,
      total: rows.length,
      items: pageRows.map((row) => ({
        ...summary(
          row,
          projects.get(stockScope(row.inventoryStock).projectId ?? ''),
        ),
        thumbnail: thumbnailsByReport.get(row.id) ?? null,
      })),
      metrics: operationalMetrics(rows),
      damageRate: {
        status: 'INSUFFICIENT_DATA',
        explanation: 'Historical exposed quantity is unavailable.',
      },
      alerts: buildDamageAlerts(
        rows,
        new Map(configs.map((config) => [config.companyId, config])),
        new Date(),
        new Set(impacts.map((item) => item.reportId)),
      ),
      canReport: grants.some(
        (grant) =>
          grant.code === p.report &&
          readers.some(
            (reader) =>
              this.auth.applies(reader, grant) ||
              this.auth.applies(grant, reader),
          ),
      ),
    };
  }

  async stock(actor: string, raw: unknown) {
    const query = fields(raw, [
      'stockId',
      'projectId',
      'locationId',
      'search',
      'page',
      'pageSize',
    ]);
    const { page, pageSize, skip } = pagination(query);
    const grants = await this.auth.grants(actor, [p.read, p.report]);
    const readers = grants.filter((grant) => grant.code === p.read);
    const reporters = grants.filter((grant) => grant.code === p.report);
    if (!readers.length || !reporters.length)
      throw new ForbiddenException('Damage report permission is required');
    const projectId =
      query.projectId === undefined
        ? undefined
        : uuid(query.projectId, 'projectId');
    const locationId =
      query.locationId === undefined
        ? undefined
        : uuid(query.locationId, 'locationId');
    const search = optionalText(query.search, 'search', 150);
    const contains = search
      ? { contains: search, mode: 'insensitive' as const }
      : undefined;
    const where: Prisma.InventoryStockWhereInput = {
      id: query.stockId === undefined ? undefined : uuid(query.stockId, 'stockId'),
      AND: [
        { location: { OR: stockLocationFilters(readers) } },
        { location: { OR: stockLocationFilters(reporters) } },
        {
          locationId,
          location: {
            isActive: true,
            OR: projectId
              ? [{ site: { projectId } }, { warehouse: { projectId } }]
              : undefined,
          },
        },
        {
          OR: [
            { usableQuantity: { gt: 0 } },
            { quarantinedQuantity: { gt: 0 } },
            { damagedQuantity: { gt: 0 } },
          ],
        },
        {
          batch: contains
            ? {
                OR: [
                  { batchCode: contains },
                  { material: { name: contains } },
                  { material: { code: contains } },
                ],
              }
            : undefined,
        },
      ],
    };
    const rows = await this.db.inventoryStock.findMany({
      where,
      include: {
        ...damageStockInclude,
        projectAllocations: true,
        reservations: { where: { status: 'ACTIVE' } },
      },
      orderBy: [{ batch: { material: { name: 'asc' } } }, { id: 'asc' }],
      skip,
      take: pageSize + 1,
    });
    const projects = await this.projects(
      rows.map((row) => stockScope(row).projectId),
    );
    const items = await Promise.all(
      rows
        .slice(0, pageSize)
        .filter((stock) => locationAcceptsActivity(stock.location))
        .map(async (stock) => {
          const held = await heldByCondition(this.db, stock.id);
          const scope = stockScope(stock);
          const current = availability(stock);
          const legacy = await this.db.damageReport.count({
            where: {
              inventoryStockId: stock.id,
              sourceCondition: null,
              status: { in: ['REPORTED', 'UNDER_INSPECTION', 'ASSESSED'] },
            },
          });
          return {
            id: stock.id,
            locationId: stock.locationId,
            locationName: locationName(stock),
            projectId: scope.projectId,
            projectName:
              projects.get(scope.projectId ?? '') ?? 'Company warehouse',
            material: stock.batch.material.name,
            materialCode: stock.batch.material.code,
            batchCode: stock.batch.batchCode,
            unit: stock.batch.material.baseUnit,
            physical: current.physicalQuantity,
            free: current.freeQuantity,
            reserved: current.reservedQuantity,
            eligible: {
              USABLE: stock.usableQuantity,
              QUARANTINED: legacy
                ? zero
                : stock.quarantinedQuantity.minus(held.quarantinedQuantity),
              DAMAGED: legacy
                ? zero
                : stock.damagedQuantity.minus(held.damagedQuantity),
            },
          };
        }),
    );
    return { items, page, hasMore: rows.length > pageSize };
  }

  async detail(actor: string, id: string) {
    const grants = await this.auth.grants(actor, [
      ...Object.values(p),
      'material_requests.read',
      'material_matching.run',
    ]);
    const report = await this.db.damageReport.findFirst({
      where: {
        id,
        ...this.scopeWhere(grants.filter((grant) => grant.code === p.read)),
      },
      include: reportInclude,
    });
    if (!report) throw new NotFoundException('Damage report not found');
    const scope = stockScope(report.inventoryStock);
    if (scope.companyId !== report.companyId)
      throw new NotFoundException('Damage report not found');
    const allowed = (code: string, at = scope) =>
      grants.some(
        (grant) => grant.code === code && this.auth.applies(grant, at),
      );
    const [projects, events, evidence, impacts, movements] = await Promise.all([
      this.projects([scope.projectId]),
      this.db.damageEvent.findMany({
        where: { reportId: id },
        include: { actor: { select: actorName } },
        orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
      }),
      allowed(p.evidence)
        ? this.db.damageEvidence.findMany({
            where: { reportId: id },
            include: { uploadedBy: { select: actorName } },
            orderBy: { uploadedAt: 'asc' },
          })
        : [],
      this.db.damageReservationImpact.findMany({
        where: { reportId: id },
        include: {
          reservation: {
            include: {
              requestItem: {
                include: {
                  request: { include: { project: { select: { name: true } } } },
                },
              },
            },
          },
        },
      }),
      this.db.stockMovement.findMany({
        where: {
          referenceId: {
            in: [
              id,
              ...report.damageAssessments.flatMap((row) => [
                ...row.materialRecoverys.map((outcome) => outcome.id),
                ...row.wasteRecords.map((outcome) => outcome.id),
              ]),
            ],
          },
        },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    const isOpen =
      report.sourceCondition &&
      report.status !== 'CANCELLED' &&
      report.status !== 'RESOLVED';
    return {
      ...summary(report, projects.get(scope.projectId ?? '')),
      balances: Object.fromEntries(
        Object.keys(stockBalances).map((key) => [
          key,
          report.inventoryStock[key as keyof typeof stockBalances],
        ]),
      ),
      assessments: report.damageAssessments.map((row) => {
        const exclusionFor = (option: Outcome) =>
          technicalExclusion(option, row, report.inventoryStock.batch);
        return {
          ...row,
          available: assessmentCapacity(row),
          eligibleOptions: options.filter((option) => !exclusionFor(option)),
          decisionRuns: row.decisionRuns.map((run) => ({
            ...run,
            eligibilityCurrent: comparisonEligibilityIsCurrent(
              run.result,
              exclusionFor,
            ),
          })),
        };
      }),
      timeline: events.map(
        ({ requestKey: _key, fingerprint: _fingerprint, ...event }) => event,
      ),
      evidence,
      movements,
      impacts: impacts.map((row) => {
        const item = row.reservation.requestItem;
        const request = item.request;
        const requestScope = {
          companyId: request.companyId,
          projectId: request.projectId,
          siteId: request.siteId,
        };
        const maySee =
          request.companyId === scope.companyId &&
          allowed('material_requests.read', requestScope);
        return {
          id: row.id,
          quantity: row.quantity,
          previousQuantity: row.previousQuantity,
          status: row.reservation.status,
          projectName: maySee ? request.project.name : null,
          requestId: maySee ? request.id : null,
          requestItemId: maySee ? item.id : null,
          canMatch: maySee && allowed('material_matching.run', requestScope),
        };
      }),
      capabilities: {
        assess: !!isOpen && allowed(p.assess),
        report: !!isOpen && allowed(p.report),
        propose: !!isOpen && allowed(p.propose),
        approveRecovery: !!isOpen && allowed(p.approveRecovery),
        verifyRecovery: !!isOpen && allowed(p.verifyRecovery),
        completeRecovery: !!isOpen && allowed(p.completeRecovery),
        completeWaste: !!isOpen && allowed(p.completeWaste),
        evidence: allowed(p.evidence),
        upload: !!isOpen && allowed(p.evidence),
        actor,
      },
    };
  }
}
