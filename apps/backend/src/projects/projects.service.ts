import { activeTeamWhere } from './project-team-scope.js';
import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { ProjectStatus, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthorizationService } from '../auth/authorization.service.js';
import { AuthorizationScopeService } from '../auth/scopes/authorization-scope.service.js';
import {
  calendarDate,
  choice,
  dateRange,
  fields,
  optionalDate,
  optionalText,
  pagination,
  requiredText,
  uuid,
} from './project-input.js';
import {
  assertProjectOperation,
  databaseCode,
  serializable,
  transitions,
} from './project-policy.js';
import { ProjectClosureService } from './project-closure.service.js';
import { auditProject } from './project-audit.js';
import { activityActions, permissions as p } from './project-permissions.js';

const selection = { company: { select: { id: true, name: true } } } as const;
const editable = [
  'code',
  'name',
  'description',
  'startDate',
  'endDate',
] as const;

function projectFields(body: Record<string, unknown>, creating = false) {
  return {
    code:
      creating || body.code !== undefined
        ? requiredText(body.code, 'code', 50)
        : undefined,
    name:
      creating || body.name !== undefined
        ? requiredText(body.name, 'name', 200)
        : undefined,
    description: optionalText(body.description, 'description', 5000),
    startDate: optionalDate(body.startDate, 'startDate'),
    endDate: optionalDate(body.endDate, 'endDate'),
  };
}

function schedule(project: { endDate: Date | null; status: ProjectStatus }) {
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const days = project.endDate
    ? Math.round((project.endDate.getTime() - today.getTime()) / 86_400_000)
    : null;
  const open = ['PLANNING', 'ACTIVE', 'ON_HOLD'].includes(project.status);
  return {
    overdue: open && days !== null && days < 0,
    upcoming: open && days !== null && days >= 0 && days <= 30,
    daysToEnd: days,
  };
}

@Injectable()
export class ProjectsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthorizationService,
    private readonly scopes: AuthorizationScopeService,
    private readonly closure: ProjectClosureService,
  ) {}

  async companies(actor: string) {
    return serializable(this.prisma, async (tx) => {
      const grants = (
        await this.auth.grants(actor, [p.read, p.create], tx)
      ).filter((grant) =>
        grant.code === p.read ? !grant.siteId : !grant.projectId,
      );
      const companies = await tx.company.findMany({
        where: {
          id: { in: [...new Set(grants.map(({ companyId }) => companyId))] },
        },
        select: { id: true, name: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      });
      const canCreate = new Set(
        grants
          .filter((grant) => grant.code === p.create && !grant.projectId)
          .map((grant) => grant.companyId),
      );
      return companies.map((company) => ({
        ...company,
        canCreate: canCreate.has(company.id),
      }));
    });
  }

  async findAll(actor: string, input: unknown) {
    const query = fields(input, [
      'companyId',
      'q',
      'status',
      'archived',
      'startFrom',
      'startTo',
      'endFrom',
      'endTo',
      'sort',
      'direction',
      'page',
      'pageSize',
    ]);
    const { page, pageSize, skip } = pagination(query);
    const companyId =
      query.companyId === undefined
        ? undefined
        : uuid(query.companyId, 'companyId');
    const q =
      query.q === undefined
        ? undefined
        : requiredText(query.q, 'q', 200).replace(/[\\%_]/g, '\\$&');
    const archived =
      query.archived === undefined
        ? undefined
        : choice(query.archived, 'archived', ['true', 'false']);
    const status =
      query.status === undefined
        ? undefined
        : choice(query.status, 'status', Object.values(ProjectStatus));
    if (
      (archived === 'true' && status && status !== 'ARCHIVED') ||
      (archived === 'false' && status === 'ARCHIVED')
    ) {
      throw new BadRequestException('Status conflicts with the archive filter');
    }
    const startFrom =
      query.startFrom === undefined
        ? undefined
        : calendarDate(query.startFrom, 'startFrom');
    const startTo =
      query.startTo === undefined
        ? undefined
        : calendarDate(query.startTo, 'startTo');
    const endFrom =
      query.endFrom === undefined
        ? undefined
        : calendarDate(query.endFrom, 'endFrom');
    const endTo =
      query.endTo === undefined
        ? undefined
        : calendarDate(query.endTo, 'endTo');
    dateRange(startFrom, startTo);
    dateRange(endFrom, endTo);
    const sort =
      query.sort === undefined
        ? 'createdAt'
        : choice(query.sort, 'sort', [
            'name',
            'code',
            'createdAt',
            'startDate',
            'endDate',
            'status',
          ]);
    const direction =
      query.direction === undefined
        ? 'desc'
        : choice(query.direction, 'direction', ['asc', 'desc']);

    return serializable(this.prisma, async (tx) => {
      const grants = (
        await this.auth.grants(actor, [p.read], tx, companyId)
      ).filter((grant) => !grant.siteId);
      if (!grants.length) return { items: [], total: 0, page, pageSize };
      const where: Prisma.ProjectWhereInput = {
        companyId,
        AND: [
          {
            OR: grants.map((grant) => ({
              companyId: grant.companyId,
              id: grant.projectId,
            })),
          },
          ...(q
            ? [
                {
                  OR: [
                    { name: { contains: q, mode: 'insensitive' as const } },
                    { code: { contains: q, mode: 'insensitive' as const } },
                  ],
                },
              ]
            : []),
        ],
        status:
          status ?? (archived === 'true' ? 'ARCHIVED' : { not: 'ARCHIVED' }),
        startDate:
          startFrom || startTo ? { gte: startFrom, lte: startTo } : undefined,
        endDate: endFrom || endTo ? { gte: endFrom, lte: endTo } : undefined,
      };
      const [rows, total] = await Promise.all([
        tx.project.findMany({
          where,
          include: selection,
          orderBy: [{ [sort]: direction }, { id: 'asc' }],
          skip,
          take: pageSize,
        }),
        tx.project.count({ where }),
      ]);
      return {
        items: rows.map((row) => ({ ...row, schedule: schedule(row) })),
        total,
        page,
        pageSize,
      };
    });
  }

  async compare(actor: string, rawIds: unknown) {
    if (typeof rawIds !== 'string' || rawIds.length > 147)
      throw new BadRequestException('Select two to four projects');
    const ids = [
      ...new Set(rawIds.split(',').map((id) => uuid(id, 'project id'))),
    ];
    if (ids.length < 2 || ids.length > 4)
      throw new BadRequestException('Select two to four projects');
    return serializable(this.prisma, async (tx) => {
      const grants = (
        await this.auth.grants(actor, [p.read, p.closure], tx)
      ).filter((grant) => !grant.siteId);
      const scope = grants
        .filter((grant) => grant.code === p.read)
        .map((grant) => ({ companyId: grant.companyId, id: grant.projectId }));
      if (!scope.length) return [];
      const rows = await tx.project.findMany({
        where: { id: { in: ids }, OR: scope },
        include: selection,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      });
      const authorized = rows.filter((row) =>
        grants.some(
          (grant) =>
            grant.code === p.closure &&
            this.auth.applies(grant, {
              companyId: row.companyId,
              projectId: row.id,
            }),
        ),
      );
      const visible = new Set(authorized.map(({ id }) => id));
      const where = { projectId: { in: [...visible] } };
      const [requests, allocations] = visible.size
        ? await Promise.all([
            tx.materialRequest.groupBy({
              by: ['projectId'],
              where: {
                ...where,
                status: { in: ['DRAFT', 'SUBMITTED', 'PARTIALLY_FULFILLED'] },
              },
              _count: { _all: true },
            }),
            tx.projectAllocation.groupBy({
              by: ['projectId'],
              where: { ...where, quantity: { gt: 0 } },
              _count: { _all: true },
            }),
          ])
        : [[], []];
      const counts = (records: typeof requests) =>
        new Map(
          records.map((record) => [record.projectId, record._count._all]),
        );
      const requestCounts = counts(requests);
      const allocationCounts = counts(allocations);
      return rows.map((row) => ({
        ...row,
        schedule: schedule(row),
        operations: visible.has(row.id)
          ? {
              requests: requestCounts.get(row.id) ?? 0,
              allocations: allocationCounts.get(row.id) ?? 0,
            }
          : undefined,
      }));
    });
  }

  async create(actorUserId: string, input: unknown) {
    const body = fields(input, ['companyId', ...editable], true);
    const companyId = uuid(body.companyId, 'companyId');
    const values = projectFields(body, true);
    dateRange(values.startDate, values.endDate);
    try {
      return await serializable(this.prisma, async (tx) => {
        await this.auth.assertPermission(
          actorUserId,
          p.create,
          { companyId },
          tx,
        );
        const project = await tx.project.create({
          data: {
            ...values,
            code: values.code!,
            name: values.name!,
            companyId,
            status: 'PLANNING',
          },
        });
        await auditProject(tx, {
          companyId,
          projectId: project.id,
          actorUserId,
          entityType: 'Project',
          entityId: project.id,
          action: 'PROJECT_CREATED',
          after: project,
        });
        return project;
      });
    } catch (error) {
      this.handleError(error);
    }
  }

  async update(actorUserId: string, id: string, input: unknown) {
    const values = projectFields(fields(input, editable, true));
    try {
      return await serializable(this.prisma, async (tx) => {
        const before = await this.requireProject(tx, actorUserId, id, p.update);
        assertProjectOperation(before, 'configure');
        dateRange(
          values.startDate === undefined ? before.startDate : values.startDate,
          values.endDate === undefined ? before.endDate : values.endDate,
        );
        const after = await tx.project.update({ where: { id }, data: values });
        await auditProject(tx, {
          companyId: before.companyId,
          projectId: id,
          actorUserId,
          entityType: 'Project',
          entityId: id,
          action: 'PROJECT_UPDATED',
          before,
          after,
        });
        return after;
      });
    } catch (error) {
      this.handleError(error);
    }
  }

  async transition(
    actorUserId: string,
    id: string,
    input: unknown,
    archive = false,
  ) {
    const body = fields(input, [
      ...(archive ? [] : ['status']),
      'reason',
      'externalObligationsAcknowledged',
    ]);
    const status = archive
      ? 'ARCHIVED'
      : choice(body.status, 'status', [
          'ACTIVE',
          'ON_HOLD',
          'COMPLETED',
          'CANCELLED',
        ]);
    const reason = optionalText(body.reason, 'reason', 1000);
    const closing =
      status === 'COMPLETED' || status === 'CANCELLED' || status === 'ARCHIVED';
    if (
      (status === 'ON_HOLD' || status === 'CANCELLED') &&
      (!reason || reason.length < 10 || !/\p{L}/u.test(reason))
    ) {
      throw new BadRequestException('Enter a reason of at least 10 characters');
    }

    return serializable(this.prisma, async (tx) => {
      const before = await this.requireProject(
        tx,
        actorUserId,
        id,
        archive ? p.archive : p.transition,
      );
      if (
        !(transitions[before.status] as readonly ProjectStatus[]).includes(
          status,
        )
      ) {
        throw new ConflictException(
          `Cannot move from ${before.status} to ${status}`,
        );
      }
      if (
        status === 'ACTIVE' &&
        !(await tx.site.count({ where: { projectId: id, status: 'ACTIVE' } }))
      ) {
        throw new ConflictException(
          'Activate at least one site before activating the project',
        );
      }
      if (closing) {
        if (body.externalObligationsAcknowledged !== true) {
          throw new BadRequestException(
            'Confirm that obligations tracked outside ReBuild are resolved',
          );
        }
        const readiness = await this.closure.evaluate(tx, before);
        if (!readiness.ready)
          throw new ConflictException(
            'Resolve outstanding obligations before closing or archiving this project',
          );
      }
      const after = await tx.project.update({
        where: { id, status: before.status },
        data: { status },
      });
      await auditProject(tx, {
        companyId: before.companyId,
        projectId: id,
        actorUserId,
        entityType: 'Project',
        entityId: id,
        action: archive ? 'PROJECT_ARCHIVED' : 'PROJECT_TRANSITIONED',
        before: { status: before.status },
        after: {
          status,
          reason,
          ...(closing ? { externalObligationsAcknowledged: true } : {}),
        },
      });
      return after;
    });
  }

  async requireProject(
    tx: Prisma.TransactionClient,
    actor: string,
    id: string,
    permission: string,
  ) {
    const project = await this.scopes.resolveProject(id, tx);
    await this.auth.assertPermission(
      actor,
      permission,
      { companyId: project.companyId, projectId: id },
      tx,
    );
    return project;
  }

  async readiness(actor: string, id: string) {
    return serializable(this.prisma, async (tx) =>
      this.closure.evaluate(
        tx,
        await this.requireProject(tx, actor, id, p.closure),
      ),
    );
  }

  private activityWhere(
    companyId: string,
    id: string,
    action?: string,
  ): Prisma.AuditLogWhereInput {
    return {
      companyId,
      action: action ?? { in: [...activityActions] },
      OR: [
        { newValues: { path: ['contextProjectId'], equals: id } },
        { newValues: { path: ['projectId'], equals: id } },
      ],
    };
  }

  async activity(actor: string, id: string, input: unknown) {
    const query = fields(input, ['page', 'pageSize', 'action']);
    const { page, pageSize, skip } = pagination(query);
    const action =
      query.action === undefined
        ? undefined
        : choice(query.action, 'action', activityActions);
    return serializable(this.prisma, async (tx) => {
      const project = await this.requireProject(tx, actor, id, p.activity);
      const where = this.activityWhere(project.companyId, id, action);
      const [items, total] = await Promise.all([
        tx.auditLog.findMany({
          where,
          omit: { ipAddress: true },
          skip,
          take: pageSize,
          orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        }),
        tx.auditLog.count({ where }),
      ]);
      return { items, total, page, pageSize };
    });
  }

  async findOne(actor: string, id: string) {
    return serializable(this.prisma, async (tx) => {
      const project = await this.requireProject(tx, actor, id, p.read);
      const grants = await this.auth.grants(
        actor,
        [
          ...Object.values(p),
          'material_requests.read',
          'material_requests.cancel',
        ],
        tx,
        project.companyId,
      );
      const capabilities = [
        ...new Set(
          grants
            .filter(
              (grant) =>
                this.auth.applies(grant, {
                  companyId: project.companyId,
                  projectId: id,
                }) &&
                (grant.code !== p.teamManage || !grant.projectId),
            )
            .map((grant) => grant.code),
        ),
      ];
      const [
        company,
        sites,
        warehouses,
        team,
        teamMembers,
        readiness,
        recentActivity,
      ] = await Promise.all([
        tx.company.findUniqueOrThrow({
          where: { id: project.companyId },
          select: selection.company.select,
        }),
        capabilities.includes(p.sitesRead)
          ? tx.site.count({ where: { projectId: id } })
          : undefined,
        capabilities.includes(p.warehousesRead)
          ? tx.warehouse.count({
              where: {
                projectId: id,
                companyId: project.companyId,
                warehouseType: 'PROJECT',
              },
            })
          : undefined,
        capabilities.includes(p.teamRead)
          ? tx.roleAssignment.count({
              where: activeTeamWhere(project.companyId, id),
            })
          : undefined,
        capabilities.includes(p.teamRead)
          ? tx.companyMember.count({
              where: {
                companyId: project.companyId,
                roleAssignments: {
                  some: activeTeamWhere(project.companyId, id),
                },
              },
            })
          : undefined,
        capabilities.includes(p.closure)
          ? this.closure.evaluate(tx, project)
          : undefined,
        capabilities.includes(p.activity)
          ? tx.auditLog.findMany({
              where: this.activityWhere(project.companyId, id),
              take: 5,
              select: {
                id: true,
                action: true,
                entityType: true,
                occurredAt: true,
              },
              orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
            })
          : undefined,
      ]);
      return {
        ...project,
        company,
        schedule: schedule(project),
        capabilities,
        overview: { sites, warehouses, team, teamMembers, readiness, recentActivity },
      };
    });
  }

  private handleError(error: unknown): never {
    if (databaseCode(error, 'P2002'))
      throw new ConflictException(
        'Project code already exists in this company',
      );
    throw error;
  }
}
