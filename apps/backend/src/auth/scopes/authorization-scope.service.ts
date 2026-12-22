import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { PermissionScope } from '../authorization.service.js';

@Injectable()
export class AuthorizationScopeService {
  constructor(private readonly prisma: PrismaService) {}

  async resolveProject(id: string, db: Prisma.TransactionClient = this.prisma) {
    const project = await db.project.findUnique({ where: { id } });
    if (!project) throw new NotFoundException('Project not found');
    return project;
  }

  async resolveSite(id: string, db: Prisma.TransactionClient = this.prisma) {
    const site = await db.site.findUnique({
      where: { id },
      include: { project: true },
    });
    if (!site) throw new NotFoundException('Site not found');
    return site;
  }

  async resolveWarehouse(
    id: string,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    const warehouse = await db.warehouse.findUnique({
      where: { id },
      include: { project: true },
    });
    if (!warehouse) throw new NotFoundException('Warehouse not found');
    if (
      warehouse.warehouseType === 'CENTRAL'
        ? warehouse.projectId !== null
        : !warehouse.project ||
          warehouse.project.companyId !== warehouse.companyId
    ) {
      throw new ForbiddenException('Invalid warehouse scope');
    }
    return warehouse;
  }

  async resolveMaterialRequest(
    requestId: string,
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<PermissionScope> {
    const request = await db.materialRequest.findUnique({
      where: { id: requestId },
      include: { project: true, site: true },
    });
    if (!request) throw new NotFoundException('Material request not found');
    if (
      request.project.companyId !== request.companyId ||
      request.site.projectId !== request.projectId
    ) {
      throw new ForbiddenException('Invalid material request scope');
    }
    return {
      companyId: request.companyId,
      projectId: request.projectId,
      siteId: request.siteId,
    };
  }

  async resolveRequestItem(requestItemId: string): Promise<PermissionScope> {
    const item = await this.prisma.materialRequestItem.findUnique({
      where: { id: requestItemId },
      select: { requestId: true },
    });
    if (!item) throw new NotFoundException('Material request item not found');
    return this.resolveMaterialRequest(item.requestId);
  }

  async resolveMatchResult(matchResultId: string): Promise<PermissionScope> {
    const result = await this.prisma.matchResult.findUnique({
      where: { id: matchResultId },
      select: { requestItem: { select: { requestId: true } } },
    });
    if (!result) throw new NotFoundException('Matching result not found');
    return this.resolveMaterialRequest(result.requestItem.requestId);
  }

async resolveInventoryLocation(
  locationId: string,
): Promise<PermissionScope> {
  const location = await this.prisma.inventoryLocation.findUnique({
    where: { id: locationId },
    include: {
      site: {
        include: {
          project: true,
        },
      },
      warehouse: {
        include: {
          project: true,
        },
      },
    },
  });

  if (!location || !location.isActive) {
    throw new NotFoundException(
      'Inventory location not found or inactive',
    );
  }

  if (location.site) {
    if (
      location.site.project.companyId !== location.companyId
    ) {
      throw new ForbiddenException(
        'Invalid inventory location scope',
      );
    }

    return {
      companyId: location.companyId,
      projectId: location.site.projectId,
      siteId: location.siteId!,
    };
  }

  if (location.warehouse) {
    if (
      !location.warehouse.isActive ||
      location.warehouse.companyId !== location.companyId ||
      (location.warehouse.project &&
        location.warehouse.project.companyId !== location.companyId)
    ) {
      throw new ForbiddenException(
        'Invalid warehouse scope',
      );
    }

    return {
      companyId: location.companyId,
      ...(location.warehouse.projectId
        ? { projectId: location.warehouse.projectId }
        : {}),
    };
  }

  throw new ForbiddenException(
    'Inventory location has no valid scope',
  );
}

}
