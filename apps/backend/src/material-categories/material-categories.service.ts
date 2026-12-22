import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuthorizationService } from '../auth/authorization.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { catalogCompany } from '../inventory/catalog-authority.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { auditProject } from '../projects/project-audit.js';
import {
  choice,
  fields,
  optionalText,
  requiredText,
  uuid,
} from '../projects/project-input.js';
import { databaseCode, serializable } from '../projects/project-policy.js';

const details = {
  categoryAttributes: {
    include: { attribute: true },
    orderBy: { attribute: { name: 'asc' as const } },
  },
} as const;

@Injectable()
export class MaterialCategoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthorizationService,
  ) {}

  private async write<T>(
    actor: string,
    operation: (tx: Prisma.TransactionClient, companyId: string) => Promise<T>,
  ) {
    try {
      return await serializable(this.prisma, async (tx) =>
        operation(tx, await catalogCompany(actor, this.auth, tx)),
      );
    } catch (error) {
      if (databaseCode(error, 'P2002'))
        throw new ConflictException('Code already exists');
      if (databaseCode(error, 'P2003'))
        throw new ConflictException(
          'Cannot remove catalog entries with related records',
        );
      throw error;
    }
  }

  create(input: unknown, actor: string) {
    const body = fields(input, ['name', 'code', 'description']);
    const data = {
      name: requiredText(body.name, 'name', 150),
      code: requiredText(body.code, 'code', 50),
      description: optionalText(body.description, 'description', 4000),
    };
    return this.write(actor, async (tx, companyId) => {
      const after = await tx.materialCategory.create({
        data,
        include: details,
      });
      await auditProject(tx, {
        companyId,
        actorUserId: actor,
        entityType: 'MaterialCategory',
        entityId: after.id,
        action: 'MATERIAL_CATEGORY_CREATED',
        after,
      });
      return after;
    });
  }

  findAll() {
    return this.prisma.materialCategory.findMany({
      include: details,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
  }

  async findOne(id: string, db: Prisma.TransactionClient = this.prisma) {
    const category = await db.materialCategory.findUnique({
      where: { id },
      include: details,
    });
    if (!category) throw new NotFoundException('Material category not found');
    return category;
  }

  update(id: string, input: unknown, actor: string) {
    const body = fields(input, ['name', 'description', 'isActive'], true);
    const { isActive } = body;
    if (isActive !== undefined && typeof isActive !== 'boolean')
      throw new BadRequestException('isActive must be boolean');
    const data = {
      name:
        body.name === undefined
          ? undefined
          : requiredText(body.name, 'name', 150),
      description: optionalText(body.description, 'description', 4000),
      isActive,
    };
    return this.write(actor, async (tx, companyId) => {
      const before = await this.findOne(id, tx);
      const after = await tx.materialCategory.update({
        where: { id },
        data,
        include: details,
      });
      await auditProject(tx, {
        companyId,
        actorUserId: actor,
        entityType: 'MaterialCategory',
        entityId: id,
        action: 'MATERIAL_CATEGORY_UPDATED',
        before,
        after,
      });
      return after;
    });
  }

  remove(id: string, actor: string) {
    return this.write(actor, async (tx, companyId) => {
      const before = await this.findOne(id, tx);
      await tx.categoryAttribute.deleteMany({ where: { categoryId: id } });
      const result = await tx.materialCategory.delete({ where: { id } });
      await auditProject(tx, {
        companyId,
        actorUserId: actor,
        entityType: 'MaterialCategory',
        entityId: id,
        action: 'MATERIAL_CATEGORY_DELETED',
        before,
        after: {},
      });
      return result;
    });
  }

  attributes() {
    return this.prisma.attributeDefinition.findMany({
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
  }

  createAttribute(input: unknown, actor: string) {
    const body = fields(input, [
      'name',
      'code',
      'dataType',
      'unit',
      'enumOptions',
    ]);
    const dataType = choice(body.dataType, 'data type', [
      'STRING',
      'NUMBER',
      'BOOLEAN',
      'ENUM',
    ]);
    if (
      dataType === 'ENUM' &&
      (!Array.isArray(body.enumOptions) ||
        !body.enumOptions.length ||
        body.enumOptions.length > 100)
    )
      throw new BadRequestException(
        'List 1 to 100 allowed options for an enum',
      );
    if (dataType !== 'ENUM' && body.enumOptions !== undefined)
      throw new BadRequestException('Options apply only to enum attributes');
    const enumOptions = Array.isArray(body.enumOptions)
      ? [
          ...new Set(
            body.enumOptions.map((value: unknown) =>
              requiredText(value, 'option', 200),
            ),
          ),
        ]
      : [];
    const data = {
      dataType,
      enumOptions,
      name: requiredText(body.name, 'name', 150),
      code: requiredText(body.code, 'code', 100),
      unit: optionalText(body.unit, 'unit', 30),
    };
    return this.write(actor, async (tx, companyId) => {
      const after = await tx.attributeDefinition.create({ data });
      await auditProject(tx, {
        companyId,
        actorUserId: actor,
        entityType: 'AttributeDefinition',
        entityId: after.id,
        action: 'ATTRIBUTE_CREATED',
        after,
      });
      return after;
    });
  }

  assignAttribute(categoryId: string, input: unknown, actor: string) {
    const body = fields(input, [
      'attributeId',
      'isRequired',
      'isHardConstraint',
    ]);
    const attributeId = uuid(body.attributeId, 'attributeId');
    const { isRequired, isHardConstraint } = body;
    if (
      typeof isRequired !== 'boolean' ||
      typeof isHardConstraint !== 'boolean'
    )
      throw new BadRequestException(
        'Supply required and hard-constraint flags',
      );
    return this.write(actor, async (tx, companyId) => {
      await this.findOne(categoryId, tx);
      const attribute = await tx.attributeDefinition.findUnique({
        where: { id: attributeId },
      });
      if (!attribute) throw new NotFoundException('Attribute not found');
      if (isRequired) {
        const missing = await tx.material.count({
          where: {
            categoryId,
            isActive: true,
            materialAttributeValues: { none: { attributeId } },
          },
        });
        if (missing)
          throw new ConflictException(
            'Assign the attribute as optional and fill in active material specifications before requiring it',
          );
      }
      const data = { isRequired, isHardConstraint };
      const where = { categoryId_attributeId: { categoryId, attributeId } };
      const before = await tx.categoryAttribute.findUnique({ where });
      const after = await tx.categoryAttribute.upsert({
        where,
        create: { categoryId, attributeId, ...data },
        update: data,
      });
      await auditProject(tx, {
        companyId,
        actorUserId: actor,
        entityType: 'CategoryAttribute',
        entityId: categoryId,
        action: 'CATEGORY_ATTRIBUTE_ASSIGNED',
        before: before ?? undefined,
        after,
      });
      return after;
    });
  }
}
