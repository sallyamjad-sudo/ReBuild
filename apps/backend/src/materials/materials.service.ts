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
  fields,
  optionalText,
  requiredText,
  uuid,
} from '../projects/project-input.js';
import { databaseCode, serializable } from '../projects/project-policy.js';

const categoryDetails = {
  include: { categoryAttributes: { include: { attribute: true } } },
} as const;
const materialDetails = {
  category: categoryDetails,
  materialAttributeValues: true,
} as const;

function specifications(
  input: unknown,
  definitions: Prisma.CategoryAttributeGetPayload<{
    include: { attribute: true };
  }>[],
) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new BadRequestException('Specifications must be an object');
  const values = input as Record<string, unknown>;
  const assigned = new Map(
    definitions.map((definition) => [definition.attributeId, definition]),
  );
  for (const key of Object.keys(values))
    if (!assigned.has(key))
      throw new BadRequestException(
        'Attribute does not belong to this category',
      );
  return definitions.flatMap(({ attributeId, isRequired, attribute }) => {
    const value = values[attributeId];
    if (value === undefined || value === null || value === '') {
      if (isRequired)
        throw new BadRequestException(`${attribute.name} is required`);
      return [];
    }
    const type = attribute.dataType;
    const valid =
      type === 'BOOLEAN'
        ? typeof value === 'boolean'
        : type === 'NUMBER'
          ? typeof value === 'number' && Number.isFinite(value)
          : typeof value === 'string' &&
            !!value.trim() &&
            value.length <= 2000 &&
            (type !== 'ENUM' ||
              !attribute.enumOptions.length ||
              attribute.enumOptions.includes(value));
    if (!valid)
      throw new BadRequestException(`Invalid ${attribute.name} specification`);
    return [{ attributeId, value: value as Prisma.InputJsonValue }];
  });
}

@Injectable()
export class MaterialsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthorizationService,
  ) {}

  async create(input: unknown, actor: string) {
    const data = fields(input, [
      'categoryId',
      'code',
      'name',
      'baseUnit',
      'description',
      'specifications',
    ]);
    const categoryId = uuid(data.categoryId, 'categoryId');
    const code = requiredText(data.code, 'code', 100);
    const name = requiredText(data.name, 'name', 200);
    const baseUnit = requiredText(data.baseUnit, 'baseUnit', 30);
    const description = optionalText(data.description, 'description', 4000);
    try {
      return await serializable(this.prisma, async (tx) => {
        const companyId = await catalogCompany(actor, this.auth, tx);
        const category = await tx.materialCategory.findFirst({
          where: { id: categoryId, isActive: true },
          ...categoryDetails,
        });
        if (!category)
          throw new NotFoundException('Active material category not found');
        const values = specifications(
          data.specifications ?? {},
          category.categoryAttributes,
        );
        const result = await tx.material.create({
          data: {
            categoryId,
            code,
            name,
            baseUnit,
            description,
            materialAttributeValues: { createMany: { data: values } },
          },
          include: materialDetails,
        });
        await auditProject(tx, {
          companyId,
          actorUserId: actor,
          entityType: 'Material',
          entityId: result.id,
          action: 'MATERIAL_CREATED',
          after: result,
        });
        return result;
      });
    } catch (error) {
      if (databaseCode(error, 'P2002'))
        throw new ConflictException('Material code already exists');
      throw error;
    }
  }

  findAll(categoryId?: string) {
    return this.prisma.material.findMany({
      where: categoryId
        ? { categoryId: uuid(categoryId, 'categoryId') }
        : undefined,
      include: materialDetails,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
  }

  async findOne(id: string, db: Prisma.TransactionClient = this.prisma) {
    const material = await db.material.findUnique({
      where: { id },
      include: materialDetails,
    });
    if (!material) throw new NotFoundException('Material not found');
    return material;
  }

  update(id: string, input: unknown, actor: string) {
    const data = fields(
      input,
      ['name', 'description', 'isActive', 'specifications'],
      true,
    );
    const name =
      data.name === undefined
        ? undefined
        : requiredText(data.name, 'name', 200);
    const description = optionalText(data.description, 'description', 4000);
    const { isActive } = data;
    if (isActive !== undefined && typeof isActive !== 'boolean')
      throw new BadRequestException('isActive must be boolean');
    return serializable(this.prisma, async (tx) => {
      const companyId = await catalogCompany(actor, this.auth, tx);
      const before = await this.findOne(id, tx);
      if (isActive === true && !before.category.isActive)
        throw new ConflictException('The material category is inactive');
      if (data.specifications !== undefined || isActive === true) {
        const values = specifications(
          data.specifications ??
            Object.fromEntries(
              before.materialAttributeValues.map((row) => [
                row.attributeId,
                row.value,
              ]),
            ),
          before.category.categoryAttributes,
        );
        if (data.specifications !== undefined) {
          await tx.materialAttributeValue.deleteMany({
            where: { materialId: id },
          });
          await tx.materialAttributeValue.createMany({
            data: values.map((value) => ({ ...value, materialId: id })),
          });
        }
      }
      const after = await tx.material.update({
        where: { id },
        data: { name, description, isActive },
        include: materialDetails,
      });
      await auditProject(tx, {
        companyId,
        actorUserId: actor,
        entityType: 'Material',
        entityId: id,
        action: 'MATERIAL_UPDATED',
        before,
        after,
      });
      return after;
    });
  }

  async remove(id: string, actor: string) {
    try {
      return await serializable(this.prisma, async (tx) => {
        const companyId = await catalogCompany(actor, this.auth, tx);
        const before = await this.findOne(id, tx);
        await tx.materialAttributeValue.deleteMany({
          where: { materialId: id },
        });
        const removed = await tx.material.delete({ where: { id } });
        await auditProject(tx, {
          companyId,
          actorUserId: actor,
          entityType: 'Material',
          entityId: id,
          action: 'MATERIAL_DELETED',
          before,
          after: {},
        });
        return removed;
      });
    } catch (error) {
      if (databaseCode(error, 'P2003'))
        throw new ConflictException(
          'Cannot delete material with related records',
        );
      throw error;
    }
  }
}
