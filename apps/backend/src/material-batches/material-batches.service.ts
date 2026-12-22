import {
  BadRequestException,
  ConflictException,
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
import { databaseCode, serializable } from '../projects/project-policy.js';
import { todayUtc } from '../inventory/inventory-quantities.js';
import { batchCreatedAction } from './material-batch-scope.js';

const dates = ['receivedAt', 'manufacturedAt', 'expiresAt'] as const;
const batchCatalogRelations = {
  material: {
    include: {
      category: {
        select: { id: true, name: true, code: true, isActive: true },
      },
    },
  },
  supplier: { select: { id: true, name: true } },
} satisfies Prisma.MaterialBatchInclude;

function batchDateFields(body: Record<string, unknown>) {
  let receivedAt: Date | null | undefined;
  if (body.receivedAt == null) receivedAt = body.receivedAt;
  else if (
    typeof body.receivedAt === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.test(
      body.receivedAt,
    ) &&
    Number.isFinite(Date.parse(body.receivedAt))
  ) {
    optionalDate(body.receivedAt.slice(0, 10), 'receivedAt date');
    receivedAt = new Date(body.receivedAt);
  } else receivedAt = optionalDate(body.receivedAt, 'receivedAt');
  return {
    receivedAt,
    manufacturedAt: optionalDate(body.manufacturedAt, 'manufacturedAt'),
    expiresAt: optionalDate(body.expiresAt, 'expiresAt'),
  };
}

function validateDates(values: {
  manufacturedAt?: Date | null;
  receivedAt?: Date | null;
  expiresAt?: Date | null;
}) {
  const received = values.receivedAt && todayUtc(values.receivedAt);
  dateRange(values.manufacturedAt, received);
  dateRange(values.manufacturedAt, values.expiresAt);
  dateRange(received, values.expiresAt);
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
    validateDates(values);
    return this.write(async (tx) => {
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
          where: {
            id: materialId,
            isActive: true,
            category: { isActive: true },
          },
          select: { id: true },
        }))
      ) {
        throw new NotFoundException('Active material not found');
      }
      await this.assertUnique(tx, companyId, materialId, batchCode);
      const after = await tx.materialBatch.create({
        data: {
          ownerCompanyId: companyId,
          materialId,
          supplierId,
          batchCode,
          ...values,
        },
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

  async findAll(actor: string, materialId?: string, companyId?: string) {
    const company =
      companyId === undefined ? undefined : uuid(companyId, 'companyId');
    return serializable(this.prisma, async (tx) => {
      const scope = await this.readScope(tx, actor, company);
      if (!scope) return [];
      return tx.materialBatch.findMany({
        where: {
          materialId:
            materialId === undefined
              ? undefined
              : uuid(materialId, 'materialId'),
          AND: [scope],
        },
        include: batchCatalogRelations,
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
          include: batchCatalogRelations,
        }));
      if (!batch) throw new NotFoundException('Material batch not found');
      return batch;
    });
  }

  async update(actor: string, id: string, input: unknown) {
    const body = fields(input, ['batchCode', 'isActive', ...dates], true);
    const isActive = body.isActive;
    if (isActive !== undefined && typeof isActive !== 'boolean')
      throw new BadRequestException('isActive must be boolean');
    const batchCode =
      body.batchCode === undefined
        ? undefined
        : requiredText(body.batchCode, 'batchCode', 100);
    const values = batchDateFields(body);
    return this.write(async (tx) => {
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
          ...[
            batch.ownerCompanyId,
            batch.supplier?.companyId,
            origin?.companyId,
          ].filter((company): company is string => !!company),
        ]),
      ];
      if (
        owners.length !== 1 ||
        owners.some((company) => !allowed.includes(company))
      )
        throw new ForbiddenException();
      const changedDate = dates.some((name) => values[name] !== undefined);
      if (changedDate)
        validateDates({
          manufacturedAt:
            values.manufacturedAt === undefined
              ? batch.manufacturedAt
              : values.manufacturedAt,
          receivedAt:
            values.receivedAt === undefined
              ? batch.receivedAt
              : values.receivedAt,
          expiresAt:
            values.expiresAt === undefined ? batch.expiresAt : values.expiresAt,
        });
      if (batchCode !== undefined)
        await this.assertUnique(tx, owners[0], batch.materialId, batchCode, id);
      const after = await tx.materialBatch.update({
        where: { id },
        data: { batchCode, isActive, ...values },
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

  async suppliers(actor: string, requestedCompany: string) {
    const companyId = uuid(requestedCompany, 'companyId');
    return serializable(this.prisma, async (tx) => {
      if (
        !(await this.companies(tx, actor, 'material_batches.create')).includes(
          companyId,
        )
      )
        throw new ForbiddenException();
      return tx.supplier.findMany({
        where: { companyId, status: 'ACTIVE' },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      });
    });
  }

  private async write<T>(work: (tx: Prisma.TransactionClient) => Promise<T>) {
    try {
      return await serializable(this.prisma, work);
    } catch (error) {
      if (databaseCode(error, 'P2002'))
        throw new ConflictException(
          'Batch code already exists for this material and company',
        );
      throw error;
    }
  }

  private async assertUnique(
    tx: Prisma.TransactionClient,
    companyId: string,
    materialId: string,
    batchCode: string,
    excluded?: string,
  ) {
    const ownership = await this.ownership(tx, [companyId]);
    const duplicate = await tx.materialBatch.findFirst({
      where: {
        AND: [ownership],
        id: excluded ? { not: excluded } : undefined,
        materialId,
        batchCode: { equals: batchCode, mode: 'insensitive' },
      },
      select: { id: true },
    });
    if (duplicate)
      throw new ConflictException(
        'Batch code already exists for this material and company',
      );
  }

  private async readScope(
    tx: Prisma.TransactionClient,
    actor: string,
    selectedCompany?: string,
  ): Promise<Prisma.MaterialBatchWhereInput | null> {
    const companies = (
      await this.companies(tx, actor, 'material_batches.read')
    ).filter((company) => !selectedCompany || selectedCompany === company);
    if (!companies.length) return null;
    return this.ownership(tx, companies);
  }

  private async ownership(
    tx: Prisma.TransactionClient,
    companies: string[],
  ): Promise<Prisma.MaterialBatchWhereInput> {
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
      AND: [
        { OR: [{ supplierId: null }, { supplier: { companyId } }] },
        {
          inventoryStocks: {
            none: { location: { companyId: { notIn: companies } } },
          },
        },
      ],
      OR: [
        { ownerCompanyId: companyId },
        {
          ownerCompanyId: null,
          OR: [
            { supplier: { companyId } },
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
