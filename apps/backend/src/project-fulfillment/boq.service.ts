import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  type CreateBoqDto,
  type ReviseBoqDto,
} from './project-fulfillment.dto.js';
import { ProjectWorkflowService } from './project-workflow.service.js';

@Injectable()
export class BoqService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workflow: ProjectWorkflowService,
  ) {}

  async list(projectId: string, userId: string) {
    await this.workflow.scope(projectId, userId, 'boq.read');
    return this.prisma.bOQ.findMany({
      where: { projectId },
      orderBy: [{ code: 'asc' }, { version: 'desc' }],
    });
  }

  async read(projectId: string, id: string, userId: string) {
    await this.workflow.scope(projectId, userId, 'boq.read');
    return this.find(this.prisma, projectId, id);
  }

  async create(projectId: string, userId: string, input: CreateBoqDto) {
    const scope = await this.workflow.scope(projectId, userId, 'boq.write');
    return this.workflow.transaction(async (tx) => {
      const items = await this.validateLines(tx, input);
      const boq = await tx.bOQ.create({
        data: {
          projectId,
          code: input.code,
          title: input.title,
          version: 1,
          status: 'DRAFT',
          preparedById: userId,
          bOQItems: { create: items },
        },
        include: { bOQItems: true },
      });
      await this.workflow.audit(
        tx,
        scope,
        userId,
        'boq.create',
        'BOQ',
        boq.id,
        boq.status,
      );
      return boq;
    });
  }

  async revise(
    projectId: string,
    id: string,
    userId: string,
    input: ReviseBoqDto,
  ) {
    const scope = await this.workflow.scope(projectId, userId, 'boq.write');
    return this.workflow.transaction(async (tx) => {
      const base = await this.find(tx, projectId, id);
      const newer = await tx.bOQ.findFirst({
        where: { projectId, code: base.code, version: { gt: base.version } },
        select: { id: true },
      });
      if (newer || !['APPROVED', 'DRAFT'].includes(base.status))
        throw new ConflictException(
          'Only the latest draft or approved BOQ can be revised',
        );
      const items = await this.validateLines(tx, input);
      if (base.status === 'DRAFT')
        await tx.bOQ.update({ where: { id }, data: { status: 'SUPERSEDED' } });
      const revision = await tx.bOQ.create({
        data: {
          projectId,
          code: base.code,
          title: input.title,
          version: base.version + 1,
          status: 'DRAFT',
          preparedById: userId,
          bOQItems: { create: items },
        },
        include: { bOQItems: true },
      });
      await this.workflow.audit(
        tx,
        scope,
        userId,
        'boq.revise',
        'BOQ',
        revision.id,
        revision.status,
      );
      return revision;
    });
  }

  async approve(projectId: string, id: string, userId: string) {
    const scope = await this.workflow.scope(projectId, userId, 'boq.approve');
    return this.workflow.transaction(async (tx) => {
      const boq = await this.find(tx, projectId, id);
      const latest = await tx.bOQ.findFirst({
        where: { projectId, code: boq.code },
        orderBy: { version: 'desc' },
      });
      if (boq.status !== 'DRAFT' || latest?.id !== id || !boq.bOQItems.length)
        throw new ConflictException(
          'Only the latest nonempty draft can be approved',
        );
      const items = await this.validateLines(tx, {
        title: boq.title,
        items: boq.bOQItems.map((item) => ({
          itemCode: item.itemCode,
          materialId: item.materialId ?? '',
          description: item.description,
          unit: item.unit,
          quantity: item.quantity.toString(),
          estimatedUnitCost: item.estimatedUnitCost?.toString(),
        })),
      });
      const previous = await tx.bOQ.findFirst({
        where: { projectId, code: boq.code, status: 'APPROVED' },
      });
      if (previous) {
        const where = { boqItem: { boqId: previous.id } };
        const boundDemand = await tx.materialDemand.findFirst({
          where: {
            ...where,
            OR: [
              { fulfilledQuantity: { gt: 0 } },
              {
                purchaseRequestItems: {
                  some: {
                    purchaseRequest: {
                      status: { notIn: ['CANCELLED', 'REJECTED'] },
                    },
                  },
                },
              },
            ],
          },
          select: { id: true },
        });
        if (boundDemand)
          throw new ConflictException(
            'Prior revision has fulfilled demand or active procurement',
          );
        await tx.materialDemand.updateMany({
          where,
          data: { status: 'CANCELLED' },
        });
        await tx.bOQ.update({
          where: { id: previous.id },
          data: { status: 'SUPERSEDED' },
        });
        await this.workflow.audit(
          tx,
          scope,
          userId,
          'boq.supersede',
          'BOQ',
          previous.id,
          'SUPERSEDED',
        );
      }
      for (const [index, item] of boq.bOQItems.entries()) {
        await tx.materialDemand.create({
          data: {
            ...scope,
            boqItemId: item.id,
            materialId: items[index].materialId,
            requiredQuantity: items[index].quantity,
            source: 'BOQ',
            status: 'OPEN',
          },
        });
      }
      await tx.bOQ.update({
        where: { id },
        data: { status: 'APPROVED', approvedAt: new Date() },
      });
      await this.workflow.audit(
        tx,
        scope,
        userId,
        'boq.approve',
        'BOQ',
        id,
        'APPROVED',
      );
      return this.find(tx, projectId, id);
    });
  }

  private async find(
    db: Prisma.TransactionClient,
    projectId: string,
    id: string,
  ) {
    const result = await db.bOQ.findFirst({
      where: { id, projectId },
      include: {
        bOQItems: { include: { demand: true }, orderBy: { itemCode: 'asc' } },
      },
    });
    if (!result) throw new NotFoundException('BOQ not found');
    return result;
  }

  private async validateLines(
    db: Prisma.TransactionClient,
    input: ReviseBoqDto,
  ) {
    if (
      new Set(input.items.map((line) => line.itemCode)).size !==
      input.items.length
    )
      throw new BadRequestException('BOQ item codes must be unique');
    if (input.items.some((line) => !line.materialId))
      throw new BadRequestException('A material is required on each BOQ line');
    const materials = await db.material.findMany({
      where: {
        id: { in: input.items.map((line) => line.materialId) },
        isActive: true,
      },
      select: { id: true, baseUnit: true },
    });
    const units = new Map(
      materials.map((material) => [material.id, material.baseUnit]),
    );
    return input.items.map((item) => {
      if (units.get(item.materialId) !== item.unit)
        throw new BadRequestException(
          'BOQ lines require an active material and its base unit',
        );
      const quantity = new Prisma.Decimal(item.quantity);
      if (quantity.lte(0))
        throw new BadRequestException('BOQ quantity must be positive');
      const { itemCode, materialId, description, unit, estimatedUnitCost } = item;
      return { itemCode, materialId, description, unit, estimatedUnitCost, quantity };
    });
  }
}
