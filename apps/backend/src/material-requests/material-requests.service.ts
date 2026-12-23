import { auditProject } from '../projects/project-audit.js';
import { assertProjectOperation, databaseCode } from '../projects/project-policy.js';
import { AuthorizationService } from '../auth/authorization.service.js';

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { compileRequirements, matchingMaterial } from '../material-matching/technical-requirements.js';

type Priority = 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT';

type MaterialItemDto = {
  materialId?: string;
  requestedQuantity?: string | number;
  unit?: string;
  singleBatchOnly?: boolean;
  notes?: string | null;
  technicalRequirements?: unknown;
};

type CreateRequestDto = {
  companyId?: string;
  projectId?: string;
  siteId?: string;
  requestedById?: string;
  priority?: Priority;
  requiredByDate?: string | null;
  notes?: string | null;
  items?: MaterialItemDto[];
};

type UpdateRequestDto = {
  priority?: Priority;
  requiredByDate?: string | null;
  notes?: string | null;
};

type UpdateItemDto = {
  requestedQuantity?: string | number;
  unit?: string;
  singleBatchOnly?: boolean;
  notes?: string | null;
  technicalRequirements?: unknown;
};

@Injectable()
export class MaterialRequestsService {
  constructor(private readonly prisma: PrismaService, private readonly auth: AuthorizationService) {}

  private validateId(value: unknown, field: string): string {
    if (
      typeof value !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        value,
      )
    ) {
      throw new BadRequestException(
        `${field} must be a valid UUID`,
      );
    }

    return value;
  }

  private parseQuantity(value: unknown): Prisma.Decimal {
    const text = typeof value === 'string' || typeof value === 'number' ? String(value) : '';

    if (!/^\d{1,15}(\.\d{1,3})?$/.test(text)) {
      throw new BadRequestException(
        'Quantity must have up to 15 integer digits and 3 decimal places',
      );
    }

    const quantity = new Prisma.Decimal(text);

    if (quantity.lte(0)) {
      throw new BadRequestException(
        'Quantity must be greater than zero',
      );
    }

    return quantity;
  }

  private parsePriority(value: unknown): Priority {
    const allowed: Priority[] = [
      'LOW',
      'NORMAL',
      'HIGH',
      'URGENT',
    ];

    if (!allowed.includes(value as Priority)) {
      throw new BadRequestException(
        'Invalid request priority',
      );
    }

    return value as Priority;
  }

  private parseDate(value: unknown): Date | null {
    if (value === null) return null;

    if (
      typeof value !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(value)
    ) {
      throw new BadRequestException(
        'requiredByDate must use YYYY-MM-DD',
      );
    }

    const date = new Date(`${value}T00:00:00.000Z`);

    if (
      Number.isNaN(date.getTime()) ||
      date.toISOString().slice(0, 10) !== value
    ) {
      throw new BadRequestException(
        'Invalid requiredByDate',
      );
    }

    return date;
  }

  private parseNotes(value: unknown): string | null {
    if (value === null) return null;

    if (typeof value !== 'string') {
      throw new BadRequestException(
        'notes must be a string',
      );
    }

    return value;
  }

  private async transaction<T>(
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.prisma.$transaction(work, {
          isolationLevel:
            Prisma.TransactionIsolationLevel.Serializable,
        });
      } catch (error: unknown) {
        if (
          databaseCode(error, 'P2034')
        ) {
          if (attempt < 2) continue;

          throw new ConflictException(
            'Concurrent request update. Please retry',
          );
        }

        throw error;
      }
    }

    throw new ConflictException(
      'Could not process material request',
    );
  }

  private async requireDraft(
    tx: Prisma.TransactionClient,
    requestId: string,
    actor: string,
    permission = 'material_requests.update',
  ) {
    const request = await tx.materialRequest.findUnique({
      where: { id: requestId }, include: { project: true, site: true },
    });

    if (!request) {
      throw new NotFoundException(
        'Material request not found',
      );
    }

    await this.authorizeRequest(tx, actor, request, permission);
    assertProjectOperation(request.project, 'initiate');
    if (request.site.status !== 'ACTIVE') throw new ConflictException('Request site is inactive');
    if (request.status !== 'DRAFT') {
      throw new ConflictException(
        'Only DRAFT material requests can be modified',
      );
    }

    return request;
  }

  private async prepareItem(
    tx: Prisma.TransactionClient,
    input: MaterialItemDto,
  ) {
    if (!input || typeof input !== 'object') {
      throw new BadRequestException(
        'Invalid material request item',
      );
    }

    const materialId = this.validateId(
      input.materialId,
      'materialId',
    );

    const requestedQuantity = this.parseQuantity(
      input.requestedQuantity,
    );

    const material = await tx.material.findUnique({
      where: { id: materialId },
      include: matchingMaterial,
    });

    if (!material) {
      throw new NotFoundException(
        'Material not found',
      );
    }

    if (!material.isActive || !material.category.isActive) {
      throw new BadRequestException(
        'Material is inactive',
      );
    }

    const unit = input.unit ?? material.baseUnit;

    if (
      typeof unit !== 'string' ||
      unit !== material.baseUnit
    ) {
      throw new BadRequestException(
        `Material unit must be ${material.baseUnit}`,
      );
    }

    if (
      input.singleBatchOnly !== undefined &&
      typeof input.singleBatchOnly !== 'boolean'
    ) {
      throw new BadRequestException(
        'singleBatchOnly must be a boolean',
      );
    }

    const technicalRequirements = compileRequirements(input.technicalRequirements, material).requirements;
    return {
      materialId,
      requestedQuantity,
      unit,
      singleBatchOnly: input.singleBatchOnly ?? false,
      ...(input.technicalRequirements !== undefined
        ? { technicalRequirements: technicalRequirements ?? Prisma.DbNull }
        : {}),
      notes:
        input.notes === undefined
          ? null
          : this.parseNotes(input.notes),
    };
  }

  async create(
    body: CreateRequestDto,
    authenticatedUserId?: string,
  ) {
    if (!authenticatedUserId) {
      throw new UnauthorizedException(
        'Authentication required',
      );
    }

    const requestedById = this.validateId(
      authenticatedUserId,
      'authenticatedUserId',
    );

    if (!body || typeof body !== 'object') {
      throw new BadRequestException(
        'Request body is required',
      );
    }

    if (
      body.requestedById !== undefined &&
      body.requestedById !== requestedById
    ) {
      throw new ForbiddenException(
        'Cannot create a request for another user',
      );
    }

    const companyId = this.validateId(
      body.companyId,
      'companyId',
    );

    const projectId = this.validateId(
      body.projectId,
      'projectId',
    );

    const siteId = this.validateId(
      body.siteId,
      'siteId',
    );

    const priority = this.parsePriority(
      body.priority ?? 'NORMAL',
    );

    const requiredByDate =
      body.requiredByDate === undefined
        ? null
        : this.parseDate(body.requiredByDate);

    const notes =
      body.notes === undefined
        ? null
        : this.parseNotes(body.notes);

    if (
      body.items !== undefined &&
      !Array.isArray(body.items)
    ) {
      throw new BadRequestException(
        'items must be an array',
      );
    }

    if ((body.items?.length ?? 0) > 100) {
      throw new BadRequestException(
        'A request can contain at most 100 items',
      );
    }

    return this.transaction(async (tx) => {
      const [company, project, site, user] =
        await Promise.all([
          tx.company.findUnique({
            where: { id: companyId },
            select: { id: true },
          }),
          tx.project.findUnique({
            where: { id: projectId },
            select: { id: true, companyId: true, status: true },
          }),
          tx.site.findUnique({
            where: { id: siteId },
            select: { id: true, projectId: true, status: true },
          }),
          tx.user.findUnique({
            where: { id: requestedById },
            select: { id: true, status: true },
          }),
        ]);

      if (!company) {
        throw new NotFoundException(
          'Company not found',
        );
      }

      if (
        !project ||
        project.companyId !== companyId
      ) {
        throw new BadRequestException(
          'Project does not belong to this company',
        );
      }

      if (
        !site ||
        site.projectId !== projectId
      ) {
        throw new BadRequestException(
          'Site does not belong to this project',
        );
      }

      if (
        !user ||
        user.status !== 'ACTIVE'
      ) {
        throw new BadRequestException(
          'Requester must be an active user',
        );
      }

      await this.auth.assertPermission(requestedById, 'material_requests.create', { companyId, projectId, siteId }, tx);
      assertProjectOperation(project, 'initiate');
      if (site.status !== 'ACTIVE') throw new ConflictException('Request site is inactive');

      const preparedItems = [];

      for (const item of body.items ?? []) {
        preparedItems.push(
          await this.prepareItem(tx, item),
        );
      }

      return tx.materialRequest.create({
        data: {
          companyId,
          projectId,
          siteId,
          requestedById,
          status: 'DRAFT',
          priority,
          requiredByDate,
          notes,
          materialRequestItems: {
            create: preparedItems,
          },
        },
        include: {
          materialRequestItems: {
            include: {
              material: true,
            },
          },
        },
      });
    });
  }


async findAll(
  companyId?: string,
  projectId?: string,
  status?: string,
  authenticatedUserId?: string,
) {
  if (!authenticatedUserId) {
    throw new UnauthorizedException(
      'Authentication required',
    );
  }

  const userId = this.validateId(
    authenticatedUserId,
    'authenticatedUserId',
  );

  const allowed = [
    'DRAFT',
    'SUBMITTED',
    'PARTIALLY_FULFILLED',
    'FULFILLED',
    'CANCELLED',
  ] as const;

  if (status && !allowed.some((value) => value === status)) {
    throw new BadRequestException(
      'Invalid request status',
    );
  }

  const validCompanyId = companyId
    ? this.validateId(companyId, 'companyId')
    : undefined;

  const validProjectId = projectId
    ? this.validateId(projectId, 'projectId')
    : undefined;

  const grants = await this.auth.grants(userId, ['material_requests.read'], undefined, validCompanyId);
  const accessibleScopes: Prisma.MaterialRequestWhereInput[] = grants.map(({ companyId, projectId, siteId }) =>
    ({ companyId, projectId, siteId, project: { companyId }, site: { project: { companyId, id: projectId } } }));
  if (!accessibleScopes.length) return [];

  return this.prisma.materialRequest.findMany({
    where: {
      AND: [
        {
          OR: accessibleScopes,
        },
        ...(validCompanyId
          ? [{ companyId: validCompanyId }]
          : []),
        ...(validProjectId
          ? [{ projectId: validProjectId }]
          : []),
        ...(status
          ? [{ status: status as (typeof allowed)[number] }]
          : []),
      ],
    },
    include: {
      project: true,
      site: true,
      materialRequestItems: true,
    },
    orderBy: {
      createdAt: 'desc',
    },
  });
}

  async findOne(id: string) {
    const request =
      await this.prisma.materialRequest.findUnique({
        where: {
          id: this.validateId(id, 'id'),
        },
        include: {
          company: true,
          project: true,
          site: true,
          materialRequestItems: {
            include: {
              material: true,
              reservations: true,
            },
          },
        },
      });

    if (!request) {
      throw new NotFoundException(
        'Material request not found',
      );
    }

    return request;
  }

  async update(
    id: string,
    body: UpdateRequestDto,
    actor: string,
  ) {
    const requestId = this.validateId(
      id,
      'id',
    );

    if (!body || typeof body !== 'object') {
      throw new BadRequestException(
        'Request body is required',
      );
    }

    const data: {
      priority?: Priority;
      requiredByDate?: Date | null;
      notes?: string | null;
    } = {};

    if (body.priority !== undefined) {
      data.priority = this.parsePriority(
        body.priority,
      );
    }

    if (body.requiredByDate !== undefined) {
      data.requiredByDate = this.parseDate(
        body.requiredByDate,
      );
    }

    if (body.notes !== undefined) {
      data.notes = this.parseNotes(
        body.notes,
      );
    }

    if (Object.keys(data).length === 0) {
      throw new BadRequestException(
        'No fields to update',
      );
    }

    return this.transaction(async (tx) => {
      await this.requireDraft(
        tx,
        requestId,
        actor,
      );

      return tx.materialRequest.update({
        where: {
          id: requestId,
        },
        data,
        include: {
          materialRequestItems: true,
        },
      });
    });
  }

  async addItem(
    id: string,
    body: MaterialItemDto,
    actor: string,
  ) {
    const requestId = this.validateId(
      id,
      'id',
    );

    return this.transaction(async (tx) => {
      await this.requireDraft(
        tx,
        requestId,
        actor,
      );

      const count =
        await tx.materialRequestItem.count({
          where: {
            requestId,
          },
        });

      if (count >= 100) {
        throw new ConflictException(
          'Maximum number of request items reached',
        );
      }

      const data = await this.prepareItem(
        tx,
        body,
      );

      return tx.materialRequestItem.create({
        data: {
          requestId,
          ...data,
        },
        include: {
          material: true,
        },
      });
    });
  }

  async updateItem(
    id: string,
    itemId: string,
    body: UpdateItemDto,
    actor: string,
  ) {
    const requestId = this.validateId(
      id,
      'id',
    );

    const validItemId = this.validateId(
      itemId,
      'itemId',
    );

    if (!body || typeof body !== 'object') {
      throw new BadRequestException(
        'Request body is required',
      );
    }

    return this.transaction(async (tx) => {
      await this.requireDraft(
        tx,
        requestId,
        actor,
      );

      const item =
        await tx.materialRequestItem.findFirst({
          where: {
            id: validItemId,
            requestId,
          },
          include: {
            material: { include: matchingMaterial },
          },
        });

      if (!item) {
        throw new NotFoundException(
          'Material request item not found',
        );
      }

      const data: {
        requestedQuantity?: Prisma.Decimal;
        unit?: string;
        singleBatchOnly?: boolean;
        notes?: string | null;
        technicalRequirements?: Prisma.InputJsonValue | typeof Prisma.DbNull;
      } = {};

      if (
        body.requestedQuantity !== undefined
      ) {
        data.requestedQuantity =
          this.parseQuantity(
            body.requestedQuantity,
          );
      }

      if (body.unit !== undefined) {
        if (
          body.unit !== item.material.baseUnit
        ) {
          throw new BadRequestException(
            `Material unit must be ${item.material.baseUnit}`,
          );
        }

        data.unit = body.unit;
      }

      if (
        body.singleBatchOnly !== undefined
      ) {
        if (
          typeof body.singleBatchOnly !==
          'boolean'
        ) {
          throw new BadRequestException(
            'singleBatchOnly must be a boolean',
          );
        }

        data.singleBatchOnly =
          body.singleBatchOnly;
      }

      if (body.notes !== undefined) {
        data.notes = this.parseNotes(
          body.notes,
        );
      }

      if (body.technicalRequirements !== undefined) {
        data.technicalRequirements = compileRequirements(body.technicalRequirements, item.material).requirements ?? Prisma.DbNull;
      }

      if (
        Object.keys(data).length === 0
      ) {
        throw new BadRequestException(
          'No fields to update',
        );
      }

      return tx.materialRequestItem.update({
        where: {
          id: validItemId,
        },
        data,
      });
    });
  }

  async removeItem(
    id: string,
    itemId: string,
    actor: string,
  ) {
    const requestId = this.validateId(
      id,
      'id',
    );

    const validItemId = this.validateId(
      itemId,
      'itemId',
    );

    return this.transaction(async (tx) => {
      await this.requireDraft(
        tx,
        requestId,
        actor,
      );

      const item =
        await tx.materialRequestItem.findFirst({
          where: {
            id: validItemId,
            requestId,
          },
        });

      if (!item) {
        throw new NotFoundException(
          'Material request item not found',
        );
      }

      const reservationCount =
        await tx.reservation.count({
          where: {
            requestItemId: validItemId,
          },
        });

      if (reservationCount > 0) {
        throw new ConflictException(
          'Cannot delete an item with reservation history',
        );
      }

      return tx.materialRequestItem.delete({
        where: {
          id: validItemId,
        },
      });
    });
  }

  async submit(id: string, actor: string) {
    const requestId = this.validateId(
      id,
      'id',
    );

    return this.transaction(async (tx) => {
      await this.requireDraft(
        tx,
        requestId,
        actor,
        'material_requests.submit',
      );

      const count =
        await tx.materialRequestItem.count({
          where: {
            requestId,
          },
        });

      if (count === 0) {
        throw new ConflictException(
          'Cannot submit a request without materials',
        );
      }

      return tx.materialRequest.update({
        where: {
          id: requestId,
        },
        data: {
          status: 'SUBMITTED',
        },
        include: {
          materialRequestItems: true,
        },
      });
    });
  }

  private async authorizeRequest(tx: Prisma.TransactionClient, actor: string,
    request: { companyId: string; projectId: string; siteId: string; project: { companyId: string }; site: { projectId: string } },
    permission: string,
  ) {
    if (request.project.companyId !== request.companyId || request.site.projectId !== request.projectId) {
      throw new ForbiddenException('Invalid material request scope');
    }
    await this.auth.assertPermission(actor, permission, {
      companyId: request.companyId, projectId: request.projectId, siteId: request.siteId,
    }, tx);
  }

  async cancel(id: string, actor: string) {
    return this.transaction(async (tx) => {
      const request = await tx.materialRequest.findUnique({ where: { id }, include: { project: true, site: true } });
      if (!request) throw new NotFoundException('Material request not found');
      await this.authorizeRequest(tx, actor, request, 'material_requests.cancel');
      assertProjectOperation(request.project, 'settle');
      if (!['DRAFT', 'SUBMITTED', 'PARTIALLY_FULFILLED'].includes(request.status)) {
        throw new ConflictException('Only open material requests can be cancelled');
      }
      const reservation = { requestItem: { requestId: id } };
      const [active, transfers] = await Promise.all([
        tx.reservation.count({ where: { ...reservation, status: 'ACTIVE' } }),
        tx.transfer.count({ where: {
          status: { in: ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'READY_TO_DISPATCH', 'IN_TRANSIT', 'ARRIVED', 'PARTIALLY_RECEIVED'] },
          transferItems: { some: { reservation } },
        } }),
      ]);
      if (active || transfers) throw new ConflictException('Settle reservations and transfers before cancelling the request');
      // Consumed reservations are the existing fulfillment ledger. Preserve their quantities and units.
      const fulfilledItems = await tx.materialRequestItem.count({
        where: { requestId: id, reservations: { some: { status: 'CONSUMED' } } },
      });
      const after = await tx.materialRequest.update({ where: { id, status: request.status }, data: { status: 'CANCELLED' } });
      await auditProject(tx, {
        companyId: request.companyId, projectId: request.projectId, actorUserId: actor,
        entityType: 'MaterialRequest', entityId: id, action: 'MATERIAL_REQUEST_CANCELLED',
        before: { ...request, fulfilledItems }, after: { ...after, fulfilledItems },
      });
      return after;
    });
  }
}
