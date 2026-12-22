import { activeTeamWhere, withinProject } from './project-team-scope.js';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import {
  AuthorizationService,
  type PermissionScope,
} from '../auth/authorization.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ProjectsService } from './projects.service.js';
import { auditProject } from './project-audit.js';
import {
  calendarDate,
  choice,
  fields,
  pagination,
  requiredText,
  uuid,
} from './project-input.js';
import { permissions as p } from './project-permissions.js';
import { assertProjectOperation, serializable } from './project-policy.js';

const delegable = new Set<string>([
  p.read,
  p.update,
  p.transition,
  p.activity,
  p.closure,
  p.sitesRead,
  p.sitesManage,
  p.warehousesRead,
  p.warehousesManage,
  p.teamRead,
  'material_requests.read',
  'material_requests.create',
  'material_requests.update',
  'material_requests.submit',
  'material_requests.cancel',
  'material_matching.read',
  'material_matching.run',
  'material_matching.confirm',
  'inventory_stock.read',
  'inventory_stock.create',
  'inventory_location.read',
  'inventory_location.create',
  'inventory_location.update',
  'reservation.read',
  'reservation.create',
  'reservation.close',
  'stock_movement.read',
  'stock_movement.create',
  'project_allocation.read',
  'project_allocation.create',
  'project_allocation.update',
]);
const siteExcluded = new Set<string>([
  p.read,
  p.update,
  p.transition,
  p.activity,
  p.closure,
  p.warehousesRead,
  p.warehousesManage,
  p.teamRead,
  'project_allocation.read',
  'project_allocation.create',
  'project_allocation.update',
]);
const roleSelect = {
  id: true,
  code: true,
  name: true,
  isSystemRole: true,
  isActive: true,
  companyId: true,
  rolePermissions: {
    select: { permission: { select: { code: true, isActive: true } } },
  },
} satisfies Prisma.RoleSelect;
type DelegatedRole = Prisma.RoleGetPayload<{ select: typeof roleSelect }>;

function memberNameFilter(value: unknown): Prisma.UserWhereInput {
  if (value === undefined) return {};
  const words = requiredText(value, 'q', 150).split(/\s+/);
  return {
    AND: words.map((word) => {
      const match = {
        contains: word.replace(/[\\%_]/g, '\\$&'),
        mode: 'insensitive' as const,
      };
      return { OR: [{ firstName: match }, { lastName: match }] };
    }),
  };
}

@Injectable()
export class ProjectTeamService {
  constructor(
    private readonly db: PrismaService,
    private readonly projects: ProjectsService,
    private readonly auth: AuthorizationService,
  ) {}

  async list(actor: string, id: string, input: unknown) {
    const query = fields(input, [
      'q',
      'siteId',
      'page',
      'pageSize',
      'includeInactive',
    ]);
    const { page, pageSize, skip } = pagination(query);
    const siteId =
      query.siteId === undefined ? undefined : uuid(query.siteId, 'siteId');
    const nameFilter = memberNameFilter(query.q);
    const includeInactive =
      query.includeInactive !== undefined &&
      choice(query.includeInactive, 'includeInactive', ['true', 'false']) ===
        'true';
    return serializable(this.db, async (tx) => {
      const project = await this.projects.requireProject(
        tx,
        actor,
        id,
        p.teamRead,
      );
      if (includeInactive)
        await this.auth.assertPermission(
          actor,
          p.teamManage,
          { companyId: project.companyId },
          tx,
        );
      const where: Prisma.RoleAssignmentWhereInput = {
        ...(includeInactive
          ? {
              ...withinProject(id),
              role: { companyId: project.companyId },
            }
          : activeTeamWhere(project.companyId, id)),
        siteId,
        companyMember: {
          companyId: project.companyId,
          status: includeInactive ? undefined : 'ACTIVE',
          user: {
            status: includeInactive ? undefined : 'ACTIVE',
            ...nameFilter,
          },
        },
      };
      const [items, total] = await Promise.all([
        tx.roleAssignment.findMany({
          where,
          skip,
          take: pageSize,
          orderBy: [{ assignedAt: 'desc' }, { id: 'desc' }],
          select: {
            id: true,
            scopeType: true,
            assignedAt: true,
            expiresAt: true,
            isActive: true,
            site: { select: { id: true, name: true } },
            role: {
              select: {
                id: true,
                name: true,
                isSystemRole: true,
                isActive: true,
              },
            },
            companyMember: {
              select: {
                id: true,
                status: true,
                user: {
                  select: { firstName: true, lastName: true, status: true },
                },
              },
            },
          },
        }),
        tx.roleAssignment.count({ where }),
      ]);
      const now = new Date();
      return {
        items: items.map(({ role, companyMember, ...assignment }) => ({
          ...assignment,
          role: {
            id: role.id,
            name: role.name,
            isSystemRole: role.isSystemRole,
          },
          companyMember: {
            id: companyMember.id,
            user: {
              firstName: companyMember.user.firstName,
              lastName: companyMember.user.lastName,
            },
          },
          current:
            assignment.isActive &&
            role.isActive &&
            companyMember.status === 'ACTIVE' &&
            companyMember.user.status === 'ACTIVE' &&
            (!assignment.expiresAt || assignment.expiresAt > now),
        })),
        total,
        page,
        pageSize,
      };
    });
  }

  async options(actor: string, id: string, input: unknown) {
    const query = fields(input, ['q', 'siteId', 'page', 'pageSize']);
    const { page, pageSize, skip } = pagination(query);
    const siteId =
      query.siteId === undefined ? undefined : uuid(query.siteId, 'siteId');
    const nameFilter = memberNameFilter(query.q);
    return serializable(this.db, async (tx) => {
      const project = await this.projects.requireProject(
        tx,
        actor,
        id,
        p.teamManage,
      );
      const scope = await this.delegationScope(tx, actor, project, siteId);
      const where: Prisma.CompanyMemberWhereInput = {
        companyId: scope.companyId,
        status: 'ACTIVE',
        user: {
          status: 'ACTIVE',
          id: { not: actor },
          ...nameFilter,
        },
      };
      const [members, total, roles, grants] = await Promise.all([
        tx.companyMember.findMany({
          where,
          skip,
          take: pageSize,
          select: {
            id: true,
            user: { select: { firstName: true, lastName: true } },
          },
          orderBy: [{ user: { lastName: 'asc' } }, { id: 'asc' }],
        }),
        tx.companyMember.count({ where }),
        tx.role.findMany({
          where: {
            companyId: scope.companyId,
            isActive: true,
            isSystemRole: false,
          },
          select: roleSelect,
          orderBy: { name: 'asc' },
        }),
        this.auth.grants(actor, [...delegable], tx, scope.companyId),
      ]);
      return {
        members,
        total,
        page,
        pageSize,
        roles: roles
          .filter((role) => this.canDelegate(role, scope, grants))
          .map(({ id, name, code }) => ({ id, name, code })),
      };
    });
  }

  async assign(actor: string, id: string, input: unknown) {
    const body = fields(
      input,
      ['companyMemberId', 'roleId', 'siteId', 'expiresOn'],
      true,
    );
    const companyMemberId = uuid(body.companyMemberId, 'companyMemberId');
    const roleId = uuid(body.roleId, 'roleId');
    const siteId =
      body.siteId === undefined ? undefined : uuid(body.siteId, 'siteId');
    const expiresAt =
      body.expiresOn === undefined || body.expiresOn === null
        ? null
        : calendarDate(body.expiresOn, 'expiresOn');
    if (expiresAt && expiresAt <= new Date())
      throw new BadRequestException('Expiration must be a future UTC date');
    return serializable(this.db, async (tx) => {
      const project = await this.projects.requireProject(
        tx,
        actor,
        id,
        p.teamManage,
      );
      assertProjectOperation(project, 'configure');
      const scope = await this.delegationScope(
        tx,
        actor,
        project,
        siteId,
        expiresAt,
      );
      const [member, role, grants] = await Promise.all([
        tx.companyMember.findFirst({
          where: {
            id: companyMemberId,
            companyId: scope.companyId,
            status: 'ACTIVE',
            user: { status: 'ACTIVE' },
          },
          select: { id: true, userId: true },
        }),
        tx.role.findFirst({
          where: { id: roleId, companyId: scope.companyId },
          select: roleSelect,
        }),
        this.auth.grants(actor, [...delegable], tx, scope.companyId),
      ]);
      if (
        !member ||
        member.userId === actor ||
        !role ||
        !this.canDelegate(role, scope, grants, expiresAt)
      ) {
        throw new ForbiddenException(
          'This membership or role cannot be delegated',
        );
      }
      const assignment = {
        companyMemberId,
        roleId,
        scopeType: siteId ? ('SITE' as const) : ('PROJECT' as const),
        projectId: siteId ? null : id,
        siteId: siteId ?? null,
      };
      const assignedAt = new Date();
      if (
        await tx.roleAssignment.count({
          where: {
            ...assignment,
            isActive: true,
            OR: [{ expiresAt: null }, { expiresAt: { gt: assignedAt } }],
          },
        })
      ) {
        throw new ConflictException(
          'This member already has the role at that scope',
        );
      }
      const after = await tx.roleAssignment.create({
        data: { ...assignment, assignedById: actor, assignedAt, expiresAt },
      });
      await auditProject(tx, {
        companyId: scope.companyId,
        projectId: id,
        actorUserId: actor,
        entityType: 'RoleAssignment',
        entityId: after.id,
        action: 'PROJECT_ROLE_ASSIGNED',
        after,
      });
      return after;
    });
  }

  async revoke(actor: string, id: string, assignmentId: string) {
    return serializable(this.db, async (tx) => {
      const project = await this.projects.requireProject(
        tx,
        actor,
        id,
        p.teamManage,
      );
      const before = await tx.roleAssignment.findFirst({
        where: {
          id: assignmentId,
          ...withinProject(id),
          isActive: true,
          companyMember: { companyId: project.companyId },
          role: { companyId: project.companyId },
        },
        include: {
          role: { select: roleSelect },
          companyMember: { select: { userId: true } },
        },
      });
      if (!before) throw new NotFoundException('Project assignment not found');
      const scope = await this.delegationScope(
        tx,
        actor,
        project,
        before.siteId ?? undefined,
        undefined,
        true,
      );
      const grants = await this.auth.grants(
        actor,
        [...delegable],
        tx,
        scope.companyId,
      );
      if (
        before.companyMember.userId === actor ||
        !this.canRevoke(before.role, scope, grants)
      ) {
        throw new ForbiddenException(
          'This assignment cannot be revoked by you',
        );
      }
      const after = await tx.roleAssignment.update({
        where: { id: assignmentId },
        data: { isActive: false },
      });
      const { role: _role, companyMember: _member, ...previous } = before;
      await auditProject(tx, {
        companyId: scope.companyId,
        projectId: id,
        actorUserId: actor,
        entityType: 'RoleAssignment',
        entityId: assignmentId,
        action: 'PROJECT_ROLE_REVOKED',
        before: previous,
        after,
      });
      return after;
    });
  }

  private async delegationScope(
    tx: Prisma.TransactionClient,
    actor: string,
    project: { companyId: string; id: string },
    siteId?: string,
    expiresAt?: Date | null,
    revoking = false,
  ) {
    const scope = { companyId: project.companyId };
    const grants = await this.auth.grants(
      actor,
      [p.teamManage],
      tx,
      scope.companyId,
    );
    if (
      !grants.some(
        (grant) =>
          this.auth.applies(grant, scope) &&
          (expiresAt === undefined ||
            !grant.expiresAt ||
            (expiresAt && grant.expiresAt >= expiresAt)),
      )
    ) {
      throw new ForbiddenException(
        'Company-level delegation authority is required for the requested duration',
      );
    }
    if (
      siteId &&
      !(await tx.site.findFirst({
        where: {
          id: siteId,
          projectId: project.id,
          status: revoking ? undefined : 'ACTIVE',
        },
        select: { id: true },
      }))
    ) {
      throw new BadRequestException(
        revoking
          ? 'Site must belong to the project'
          : 'Site must be active and belong to the project',
      );
    }
    return { ...scope, projectId: project.id, siteId };
  }

  private canDelegate(
    role: DelegatedRole,
    scope: PermissionScope,
    grants: Awaited<ReturnType<AuthorizationService['grants']>>,
    expiresAt?: Date | null,
  ) {
    return (
      role.isActive &&
      !role.isSystemRole &&
      role.companyId === scope.companyId &&
      role.rolePermissions.length > 0 &&
      role.rolePermissions.every(
        ({ permission }) =>
          permission.isActive &&
          delegable.has(permission.code) &&
          (!scope.siteId || !siteExcluded.has(permission.code)) &&
          grants.some(
            (grant) =>
              grant.code === permission.code &&
              this.auth.applies(grant, scope) &&
              (expiresAt === undefined ||
                !grant.expiresAt ||
                (expiresAt && grant.expiresAt >= expiresAt)),
          ),
      )
    );
  }

  private canRevoke(
    role: DelegatedRole,
    scope: PermissionScope,
    grants: Awaited<ReturnType<AuthorizationService['grants']>>,
  ) {
    if (role.isSystemRole || role.companyId !== scope.companyId) return false;
    if (!role.isActive) return true;
    return role.rolePermissions.every(
      ({ permission }) =>
        !permission.isActive ||
        (delegable.has(permission.code) &&
          grants.some(
            (grant) =>
              grant.code === permission.code && this.auth.applies(grant, scope),
          )),
    );
  }
}
