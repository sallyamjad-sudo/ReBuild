import {
  coordinateFields,
  locationCoordinates,
} from '../projects/location-coordinates.js';
import { ConflictException, Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthorizationService } from '../auth/authorization.service.js';
import { AuthorizationScopeService } from '../auth/scopes/authorization-scope.service.js';
import { ProjectClosureService } from '../projects/project-closure.service.js';
import {
  assertProjectOperation,
  serializable,
} from '../projects/project-policy.js';
import { auditProject } from '../projects/project-audit.js';
import {
  choice,
  fields,
  optionalText,
  pagination,
  requiredText,
  uuid,
} from '../projects/project-input.js';
import { permissions as p } from '../projects/project-permissions.js';

@Injectable()
export class SitesService {
  constructor(
    private readonly db: PrismaService,
    private readonly auth: AuthorizationService,
    private readonly scopes: AuthorizationScopeService,
    private readonly closure: ProjectClosureService,
  ) {}

  async findAll(actor: string, input: unknown) {
    const query = fields(input, ['projectId', 'page', 'pageSize']);
    const projectId =
      query.projectId === undefined
        ? undefined
        : uuid(query.projectId, 'projectId');
    const { page, pageSize, skip } = pagination(query);
    return serializable(this.db, async (tx) => {
      const grants = await this.auth.grants(actor, [p.sitesRead], tx);
      if (!grants.length) return { items: [], total: 0, page, pageSize };
      const where: Prisma.SiteWhereInput = {
        projectId,
        OR: grants.map((grant) => ({
          id: grant.siteId,
          project: { companyId: grant.companyId, id: grant.projectId },
        })),
      };
      const [items, total] = await Promise.all([
        tx.site.findMany({
          where,
          orderBy: [{ name: 'asc' }, { id: 'asc' }],
          skip,
          take: pageSize,
        }),
        tx.site.count({ where }),
      ]);
      return { items, total, page, pageSize };
    });
  }

  async findOne(actor: string, id: string) {
    return serializable(this.db, async (tx) => {
      const { project, ...site } = await this.scopes.resolveSite(id, tx);
      await this.auth.assertPermission(
        actor,
        p.sitesRead,
        { companyId: project.companyId, projectId: project.id, siteId: id },
        tx,
      );
      const where = {
        companyId: project.companyId,
        siteId: id,
        warehouseId: null,
      };
      const [inventoryLocation, checks] = await Promise.all([
        tx.inventoryLocation.findFirst({
          where,
          select: { id: true, isActive: true },
        }),
        this.closure.locationChecks(tx, where),
      ]);
      const grants = await this.auth.grants(
        actor,
        [p.sitesManage],
        tx,
        project.companyId,
      );
      const canManage =
        ['PLANNING', 'ACTIVE', 'ON_HOLD'].includes(project.status) &&
        grants.some((grant) =>
          this.auth.applies(grant, {
            companyId: project.companyId,
            projectId: project.id,
            siteId: id,
          }),
        );
      return { ...site, inventoryLocation, checks, canManage };
    });
  }

  async create(actorUserId: string, input: unknown) {
    const body = fields(
      input,
      ['projectId', 'name', 'address', ...coordinateFields],
      true,
    );
    const projectId = uuid(body.projectId, 'projectId');
    const name = requiredText(body.name, 'name', 200);
    const address = optionalText(body.address, 'address', 2000);
    const coordinates = locationCoordinates(body);
    return serializable(this.db, async (tx) => {
      const project = await this.scopes.resolveProject(projectId, tx);
      await this.auth.assertPermission(
        actorUserId,
        p.sitesManage,
        { companyId: project.companyId, projectId },
        tx,
      );
      assertProjectOperation(project, 'configure');
      const after = await tx.site.create({
        data: { projectId, name, address, status: 'ACTIVE', ...coordinates },
      });
      await auditProject(tx, {
        companyId: project.companyId,
        projectId,
        actorUserId,
        entityType: 'Site',
        entityId: after.id,
        action: 'SITE_CREATED',
        after,
      });
      return after;
    });
  }

  async update(actorUserId: string, id: string, input: unknown) {
    const body = fields(
      input,
      ['name', 'address', 'status', ...coordinateFields],
      true,
    );
    const name =
      body.name === undefined
        ? undefined
        : requiredText(body.name, 'name', 200);
    const address = optionalText(body.address, 'address', 2000);
    const coordinates = locationCoordinates(body);
    const status =
      body.status === undefined
        ? undefined
        : choice(body.status, 'status', ['ACTIVE', 'INACTIVE']);
    return serializable(this.db, async (tx) => {
      const { project, ...before } = await this.scopes.resolveSite(id, tx);
      const scope = {
        companyId: project.companyId,
        projectId: project.id,
        siteId: id,
      };
      await this.auth.assertPermission(actorUserId, p.sitesManage, scope, tx);
      assertProjectOperation(project, 'configure');
      if (status === 'INACTIVE' && before.status !== status) {
        if (
          project.status === 'ACTIVE' &&
          (await tx.site.count({
            where: { projectId: project.id, status: 'ACTIVE' },
          })) <= 1
        ) {
          throw new ConflictException(
            'An active project must keep at least one active site',
          );
        }
        await this.closure.assertLocationCanDeactivate(tx, { siteId: id });
        await tx.inventoryLocation.updateMany({
          where: { siteId: id, isActive: true },
          data: { isActive: false },
        });
      }
      const after = await tx.site.update({
        where: { id },
        data: { name, address, status, ...coordinates },
      });
      await auditProject(tx, {
        ...scope,
        actorUserId,
        entityType: 'Site',
        entityId: id,
        action: 'SITE_UPDATED',
        before,
        after,
      });
      return after;
    });
  }
}
