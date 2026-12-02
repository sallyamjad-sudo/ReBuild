import {
  coordinateFields,
  locationCoordinates,
} from '../projects/location-coordinates.js';
import { BadRequestException, Injectable } from '@nestjs/common';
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
export class WarehousesService {
  constructor(
    private readonly db: PrismaService,
    private readonly auth: AuthorizationService,
    private readonly scopes: AuthorizationScopeService,
    private readonly closure: ProjectClosureService,
  ) {}

  async findAll(actor: string, input: unknown) {
    const query = fields(input, [
      'companyId',
      'projectId',
      'type',
      'page',
      'pageSize',
    ]);
    const companyId =
      query.companyId === undefined
        ? undefined
        : uuid(query.companyId, 'companyId');
    const projectId =
      query.projectId === undefined
        ? undefined
        : uuid(query.projectId, 'projectId');
    const warehouseType =
      query.type === undefined
        ? undefined
        : choice(query.type, 'type', ['CENTRAL', 'PROJECT']);
    const { page, pageSize, skip } = pagination(query);
    return serializable(this.db, async (tx) => {
      const grants = (
        await this.auth.grants(actor, [p.warehousesRead], tx, companyId)
      ).filter((grant) => !grant.siteId);
      if (!grants.length) return { items: [], total: 0, page, pageSize };
      const where: Prisma.WarehouseWhereInput = {
        companyId,
        projectId,
        warehouseType,
        OR: grants.flatMap((grant) => [
          {
            companyId: grant.companyId,
            warehouseType: 'PROJECT' as const,
            project: { id: grant.projectId, companyId: grant.companyId },
          },
          ...(!grant.projectId
            ? [
                {
                  companyId: grant.companyId,
                  warehouseType: 'CENTRAL' as const,
                  projectId: null,
                },
              ]
            : []),
        ]),
      };
      const [items, total] = await Promise.all([
        tx.warehouse.findMany({
          where,
          orderBy: [{ name: 'asc' }, { id: 'asc' }],
          skip,
          take: pageSize,
        }),
        tx.warehouse.count({ where }),
      ]);
      return { items, total, page, pageSize };
    });
  }

  async findOne(actor: string, id: string) {
    return serializable(this.db, async (tx) => {
      const { project, ...warehouse } = await this.scopes.resolveWarehouse(
        id,
        tx,
      );
      await this.auth.assertPermission(
        actor,
        p.warehousesRead,
        {
          companyId: warehouse.companyId,
          projectId: warehouse.projectId ?? undefined,
        },
        tx,
      );
      const where = {
        companyId: warehouse.companyId,
        warehouseId: id,
        siteId: null,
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
        [p.warehousesManage],
        tx,
        warehouse.companyId,
      );
      const canManage =
        (!project ||
          ['PLANNING', 'ACTIVE', 'ON_HOLD'].includes(project.status)) &&
        grants.some((grant) =>
          this.auth.applies(grant, {
            companyId: warehouse.companyId,
            projectId: warehouse.projectId ?? undefined,
          }),
        );
      return { ...warehouse, inventoryLocation, checks, canManage };
    });
  }

  async create(actorUserId: string, input: unknown) {
    const body = fields(
      input,
      [
        'companyId',
        'projectId',
        'warehouseType',
        'name',
        'address',
        ...coordinateFields,
      ],
      true,
    );
    const companyId = uuid(body.companyId, 'companyId');
    const warehouseType = choice(body.warehouseType, 'warehouseType', [
      'CENTRAL',
      'PROJECT',
    ]);
    const projectId =
      body.projectId === null || body.projectId === undefined
        ? null
        : uuid(body.projectId, 'projectId');
    if ((warehouseType === 'PROJECT') !== !!projectId)
      throw new BadRequestException(
        'Only project warehouses must specify a project',
      );
    const name = requiredText(body.name, 'name', 200);
    const address = optionalText(body.address, 'address', 2000);
    const coordinates = locationCoordinates(body);
    return serializable(this.db, async (tx) => {
      const project = projectId
        ? await this.scopes.resolveProject(projectId, tx)
        : null;
      if (project && project.companyId !== companyId)
        throw new BadRequestException(
          'Warehouse and project must belong to the same company',
        );
      await this.auth.assertPermission(
        actorUserId,
        p.warehousesManage,
        { companyId, projectId: projectId ?? undefined },
        tx,
      );
      if (project) assertProjectOperation(project, 'configure');
      const after = await tx.warehouse.create({
        data: {
          companyId,
          projectId,
          warehouseType,
          ...coordinates,
          name,
          address,
          isActive: true,
        },
      });
      await auditProject(tx, {
        companyId,
        projectId,
        actorUserId,
        entityType: 'Warehouse',
        entityId: after.id,
        action: 'WAREHOUSE_CREATED',
        after,
      });
      return after;
    });
  }

  async update(actorUserId: string, id: string, input: unknown) {
    const body = fields(
      input,
      ['name', 'address', 'isActive', ...coordinateFields],
      true,
    );
    const name =
      body.name === undefined
        ? undefined
        : requiredText(body.name, 'name', 200);
    const address = optionalText(body.address, 'address', 2000);
    const coordinates = locationCoordinates(body);
    const isActive = body.isActive;
    if (isActive !== undefined && typeof isActive !== 'boolean')
      throw new BadRequestException('isActive must be boolean');
    return serializable(this.db, async (tx) => {
      const { project, ...before } = await this.scopes.resolveWarehouse(id, tx);
      const { companyId, projectId } = before;
      await this.auth.assertPermission(
        actorUserId,
        p.warehousesManage,
        { companyId, projectId: projectId ?? undefined },
        tx,
      );
      if (project) assertProjectOperation(project, 'configure');
      if (isActive === false && before.isActive) {
        await this.closure.assertLocationCanDeactivate(tx, { warehouseId: id });
        await tx.inventoryLocation.updateMany({
          where: { warehouseId: id, isActive: true },
          data: { isActive: false },
        });
      }
      const after = await tx.warehouse.update({
        where: { id },
        data: { name, address, isActive, ...coordinates },
      });
      await auditProject(tx, {
        companyId,
        projectId,
        actorUserId,
        entityType: 'Warehouse',
        entityId: id,
        action: 'WAREHOUSE_UPDATED',
        before,
        after,
      });
      return after;
    });
  }
}
