import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { AuthorizationService } from '../auth/authorization.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { auditProject } from '../projects/project-audit.js';
import {
  dateRange,
  fields,
  optionalDate,
  requiredText,
  uuid,
} from '../projects/project-input.js';
import { serializable } from '../projects/project-policy.js';
import { batchCreatedAction } from './material-batch-scope.js';

const dates = ['receivedAt', 'manufacturedAt', 'expiresAt'] as const;

function batchDateFields(body: Record<string, unknown>) {
  let receivedAt: Date | null | undefined;
  if (body.receivedAt == null) receivedAt = body.receivedAt;
  else if (
    typeof body.receivedAt === 'string' &&
    Number.isFinite(Date.parse(body.receivedAt))
  ) {
    receivedAt = new Date(body.receivedAt);
  } else throw new BadRequestException('Invalid receivedAt date');
  return {
    receivedAt,
    manufacturedAt: optionalDate(body.manufacturedAt, 'manufacturedAt'),
    expiresAt: optionalDate(body.expiresAt, 'expiresAt'),
  };
}

@Injectable()
export class MaterialBatchesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthorizationService,
  ) {}

  async create(actor: string, input: unknown) {
    const body = fields(
      input,
      ['companyId', 'materialId', 'supplierId', 'batchCode', ...dates],
      true,
    );
    const materialId = uuid(body.materialId, 'materialId');
    const supplierId =
      body.supplierId == null ? undefined : uuid(body.supplierId, 'supplierId');
    const requestedCompany =
      body.companyId === undefined
        ? undefined
        : uuid(body.companyId, 'companyId');
    const batchCode = requiredText(body.batchCode, 'batchCode', 100);
    const values = batchDateFields(body);
    dateRange(values.manufacturedAt, values.expiresAt);
    return serializable(this.prisma, async (tx) => {
      const allowed = await this.companies(
        tx,
        actor,
        'material_batches.create',
      );
      if (
        !allowed.length ||
        (requestedCompany && !allowed.includes(requestedCompany))
      )
        throw new ForbiddenException();
      const supplier = supplierId
        ? await tx.supplier.findFirst({
            where: {
              id: supplierId,
              companyId: requestedCompany ?? { in: allowed },
              status: 'ACTIVE',
            },
            select: { companyId: true },
          })
        : null;
      if (supplierId && !supplier)
        throw new NotFoundException('Available supplier not found');
      const companyId =
        supplier?.companyId ??
        requestedCompany ??
        (allowed.length === 1 ? allowed[0] : undefined);
      if (!companyId)
        throw new BadRequestException('Choose a company for the batch');
      if (
        !(await tx.material.findFirst({
          where: { id: materialId, isActive: true },
          select: { id: true },
        }))
      ) {
        throw new NotFoundException('Active material not found');
      }
      const after = await tx.materialBatch.create({
        data: { materialId, supplierId, batchCode, ...values },
      });
      await auditProject(tx, {
        companyId,
        actorUserId: actor,
        entityId: after.id,
        entityType: 'MaterialBatch',
        action: batchCreatedAction,
        after,
      });
      return after;
    });
  }

  async findAll(actor: string, materialId?: string) {
    return serializable(this.prisma, async (tx) => {
      const scope = await this.readScope(tx, actor);
      if (!scope) return [];
      return tx.materialBatch.findMany({
        where: {
          materialId:
            materialId === undefined
              ? undefined
              : uuid(materialId, 'materialId'),
          AND: [scope],
        },
        include: { material: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
    });
  }

  async findOne(actor: string, id: string) {
    return serializable(this.prisma, async (tx) => {
      const scope = await this.readScope(tx, actor);
      const batch =
        scope &&
        (await tx.materialBatch.findFirst({
          where: { id, AND: [scope] },
          include: { material: true },
        }));
      if (!batch) throw new NotFoundException('Material batch not found');
      return batch;
    });
  }

  async update(actor: string, id: string, input: unknown) {
    const body = fields(input, ['batchCode', ...dates], true);
    const batchCode =
      body.batchCode === undefined
        ? undefined
        : requiredText(body.batchCode, 'batchCode', 100);
    const values = batchDateFields(body);
    return serializable(this.prisma, async (tx) => {
      const allowed = await this.companies(
        tx,
        actor,
        'material_batches.update',
      );
      if (!allowed.length) throw new ForbiddenException();
      const batch = await tx.materialBatch.findUnique({
        where: { id },
        include: {
          supplier: { select: { companyId: true } },
          inventoryStocks: {
            select: { location: { select: { companyId: true } } },
          },
        },
      });
      if (!batch) throw new NotFoundException('Material batch not found');
      const origin = await tx.auditLog.findFirst({
        where: {
          entityId: id,
          entityType: 'MaterialBatch',
          action: batchCreatedAction,
        },
        select: { companyId: true },
      });
      const owners = [
        ...new Set([
          ...batch.inventoryStocks.map(({ location }) => location.companyId),
          ...[batch.supplier?.companyId, origin?.companyId].filter(
            (company): company is string => !!company,
          ),
        ]),
      ];
      if (
        !owners.length ||
        owners.some((company) => !allowed.includes(company))
      )
        throw new ForbiddenException();
      dateRange(
        values.manufacturedAt === undefined
          ? batch.manufacturedAt
          : values.manufacturedAt,
        values.expiresAt === undefined ? batch.expiresAt : values.expiresAt,
      );
      const after = await tx.materialBatch.update({
        where: { id },
        data: { batchCode, ...values },
      });
      await auditProject(tx, {
        companyId: origin?.companyId ?? owners[0],
        actorUserId: actor,
        entityId: id,
        entityType: 'MaterialBatch',
        action: 'MATERIAL_BATCH_UPDATED',
        before: batch,
        after,
      });
      return after;
    });
  }

  private async readScope(
    tx: Prisma.TransactionClient,
    actor: string,
  ): Promise<Prisma.MaterialBatchWhereInput | null> {
    const companies = await this.companies(tx, actor, 'material_batches.read');
    if (!companies.length) return null;
    const companyId = { in: companies };
    const origins = await tx.auditLog.findMany({
      where: {
        companyId,
        entityType: 'MaterialBatch',
        action: batchCreatedAction,
        entityId: { not: null },
      },
      select: { entityId: true },
    });
    return {
      OR: [
        { supplier: { companyId } },
        {
          supplierId: null,
          OR: [
            { inventoryStocks: { some: { location: { companyId } } } },
            {
              id: {
                in: origins.flatMap(({ entityId }) =>
                  entityId ? [entityId] : [],
                ),
              },
            },
          ],
        },
      ],
    };
  }

  private async companies(
    tx: Prisma.TransactionClient,
    actor: string,
    code: string,
  ) {
    const grants = await this.auth.grants(actor, [code], tx);
    return [
      ...new Set(
        grants
          .filter(({ projectId }) => !projectId)
          .map(({ companyId }) => companyId),
      ),
    ];
  }
}
