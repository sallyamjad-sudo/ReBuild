import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AuthorizationService } from '../auth/authorization.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

@Injectable()
export class FulfillmentConfigurationService {
  constructor(private readonly prisma: PrismaService, private readonly authorization: AuthorizationService) {}

  async verifyLocation(actor: string, companyId: string, input: { siteId?: string; warehouseId?: string; latitude: string; longitude: string; timeZone?: string }) {
    if (Boolean(input.siteId) === Boolean(input.warehouseId)) throw new BadRequestException('Provide exactly one siteId or warehouseId');
    const now = new Date();
    const latitude = Number(input.latitude);
    const longitude = Number(input.longitude);
    if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 || !Number.isFinite(longitude) || Math.abs(longitude) > 180)
      throw new BadRequestException('Coordinates are outside valid geographic ranges');
    let siteId: string | null = null;
    let warehouseId: string | null = null;
    let inventoryLocationId: string | null = null;
    let projectId: string;
    if (input.siteId) {
      const site = await this.prisma.site.findFirst({ where: { id: input.siteId, status: 'ACTIVE', project: { companyId, status: 'ACTIVE' } }, select: { id: true, projectId: true } });
      if (!site) throw new NotFoundException('Active company project site not found');
      siteId = site.id;
      projectId = site.projectId;
    } else {
      const warehouse = await this.prisma.warehouse.findFirst({ where: { id: input.warehouseId, companyId, isActive: true, projectId: { not: null }, project: { status: 'ACTIVE' } }, select: { id: true, projectId: true, inventoryLocations: { select: { id: true, isActive: true } } } });
      if (!warehouse?.projectId) throw new NotFoundException('Active project warehouse not found');
      const location = warehouse.inventoryLocations;
      if (!location?.isActive) throw new ConflictException('Warehouse requires one active inventory location');
      warehouseId = warehouse.id;
      projectId = warehouse.projectId;
      inventoryLocationId = location.id;
    }
    await this.authorization.assertPermission(actor, 'fulfillment.location.verify', {
      companyId,
      projectId,
      ...(siteId ? { siteId } : {}),
    });
    return this.prisma.$transaction(async tx => {
      const existing = await tx.fulfillmentLocation.findFirst({ where: siteId ? { siteId } : { inventoryLocationId } });
      if (existing && (existing.companyId !== companyId || existing.supplierId !== null)) throw new ConflictException('Existing fulfillment location belongs to an incompatible record');
      const metadata = { source: 'SYNTHETIC_GRADUATION_DEMO', verification: 'Authorized local fixture setup' };
      const location = existing
        ? await tx.fulfillmentLocation.update({ where: { id: existing.id }, data: { latitude, longitude, timeZone: input.timeZone ?? 'Asia/Riyadh', verifiedAt: now, verifiedById: actor, revokedAt: null, metadata } })
        : await tx.fulfillmentLocation.create({ data: { companyId, siteId, warehouseId, inventoryLocationId, latitude, longitude, timeZone: input.timeZone ?? 'Asia/Riyadh', verifiedAt: now, verifiedById: actor, metadata } });
      await tx.auditLog.create({ data: { companyId, actorUserId: actor, action: existing ? 'FULFILLMENT_LOCATION_REVERIFIED' : 'FULFILLMENT_LOCATION_VERIFIED', entityType: 'FulfillmentLocation', entityId: location.id, newValues: { siteId, warehouseId, syntheticCoordinates: true }, occurredAt: now } });
      return location;
    });
  }

  async createRate(actor: string, companyId: string, input: { materialId: string; originId: string; destinationId: string; vehicleProfile: string; currencyCode: string; capacityQuantity: string; fixedChargePerTrip?: string; chargePerKilometer?: string; handlingPerUnit?: string; deliveryChargePerTrip?: string; handlingSeconds: number; effectiveFrom: string; effectiveUntil?: string }) {
    await this.authorization.assertPermission(actor, 'fulfillment.rate.create', { companyId });
    const now = new Date();
    const start = new Date(input.effectiveFrom);
    const end = input.effectiveUntil ? new Date(input.effectiveUntil) : null;
    if (!Number.isFinite(+start) || start > now || (end && (!Number.isFinite(+end) || end <= start || end <= now)))
      throw new BadRequestException('Rate validity must be current and have an end after its start');
    let capacity: Prisma.Decimal;
    let charges: Array<Prisma.Decimal | undefined>;
    try {
      capacity = new Prisma.Decimal(input.capacityQuantity);
      charges = [input.fixedChargePerTrip, input.chargePerKilometer, input.handlingPerUnit, input.deliveryChargePerTrip]
        .map((value) => value === undefined ? undefined : new Prisma.Decimal(value));
    } catch {
      throw new BadRequestException('Transport rate quantities and charges must be valid decimals');
    }
    if (capacity.lte(0) || charges.some((value) => value?.lt(0)))
      throw new BadRequestException('Transport rate capacity must be positive and charges cannot be negative');
    const material = await this.prisma.material.findFirst({ where: { id: input.materialId, isActive: true }, select: { id: true } });
    if (!material) throw new NotFoundException('Active material not found');
    if (input.originId === input.destinationId) throw new BadRequestException('Rate origin and destination must differ');
    const points = await this.prisma.fulfillmentLocation.findMany({ where: { id: { in: [input.originId, input.destinationId] }, companyId, verifiedAt: { lte: now }, verifiedById: { not: null }, revokedAt: null }, select: { id: true } });
    if (points.length !== 2) throw new ConflictException('Both rate locations must be verified in this company');
    if (![input.fixedChargePerTrip, input.chargePerKilometer, input.handlingPerUnit, input.deliveryChargePerTrip].some(value => value !== undefined))
      throw new BadRequestException('At least one transport charge is required');
    return this.prisma.$transaction(async tx => {
      const conflict = await tx.fulfillmentRate.findFirst({ where: { companyId, materialId: input.materialId, originId: input.originId, destinationId: input.destinationId, vehicleProfile: input.vehicleProfile, approvedAt: { not: null }, revokedAt: null, AND: [{ OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: start } }] }, ...(end ? [{ effectiveFrom: { lt: end } }] : [])] }, select: { id: true } });
      if (conflict) throw new ConflictException('An active approved rate already exists for this route and vehicle');
      const rate = await tx.fulfillmentRate.create({ data: { companyId, materialId: input.materialId, originId: input.originId, destinationId: input.destinationId, vehicleProfile: input.vehicleProfile, currencyCode: input.currencyCode, capacityQuantity: input.capacityQuantity, fixedChargePerTrip: input.fixedChargePerTrip, chargePerKilometer: input.chargePerKilometer, handlingPerUnit: input.handlingPerUnit, deliveryChargePerTrip: input.deliveryChargePerTrip, handlingSeconds: input.handlingSeconds, effectiveFrom: start, effectiveUntil: end } });
      await tx.auditLog.create({ data: { companyId, actorUserId: actor, action: 'FULFILLMENT_RATE_CREATED', entityType: 'FulfillmentRate', entityId: rate.id, newValues: { materialId: rate.materialId, originId: rate.originId, destinationId: rate.destinationId, currencyCode: rate.currencyCode, capacityQuantity: rate.capacityQuantity.toString() }, occurredAt: now } });
      return rate;
    });
  }

  async approveRate(actor: string, companyId: string, rateId: string, reason: string) {
    await this.authorization.assertPermission(actor, 'fulfillment.rate.approve', { companyId });
    const now = new Date();
    return this.prisma.$transaction(async tx => {
      const rate = await tx.fulfillmentRate.findFirst({ where: { id: rateId, companyId, revokedAt: null }, include: { origin: true, destination: true, material: true } });
      if (!rate) throw new NotFoundException('Fulfillment rate not found');
      if (rate.approvedAt || rate.approvedById) throw new ConflictException('Fulfillment rate is already approved');
      if (rate.effectiveFrom > now || (rate.effectiveUntil && rate.effectiveUntil <= now) || !rate.material.isActive ||
        !rate.origin || !rate.destination || rate.origin.verifiedAt === null || rate.destination.verifiedAt === null ||
        rate.origin.verifiedById === null || rate.destination.verifiedById === null || rate.origin.revokedAt || rate.destination.revokedAt ||
        rate.capacityQuantity.lte(0) || rate.handlingSeconds === null || rate.handlingSeconds < 0 ||
        ![rate.fixedChargePerTrip, rate.chargePerKilometer, rate.handlingPerUnit, rate.deliveryChargePerTrip].some(value => value !== null) ||
        [rate.fixedChargePerTrip, rate.chargePerKilometer, rate.handlingPerUnit, rate.deliveryChargePerTrip].some(value => value?.lt(0)))
        throw new ConflictException('Rate terms and both verified locations must be active before approval');
      const creator = await tx.auditLog.findFirst({
        where: {
          companyId,
          entityType: 'FulfillmentRate',
          entityId: rate.id,
          action: 'FULFILLMENT_RATE_CREATED',
        },
        orderBy: { occurredAt: 'desc' },
        select: { actorUserId: true },
      });
      if (!creator)
        throw new ConflictException('Transport rate creator audit evidence is required before approval');
      if (creator.actorUserId === actor)
        throw new ForbiddenException('A transport rate creator cannot approve the same rate');
      const transition = await tx.fulfillmentRate.updateMany({
        where: { id: rate.id, companyId, approvedAt: null, approvedById: null, revokedAt: null },
        data: { approvedAt: now, approvedById: actor },
      });
      if (transition.count !== 1)
        throw new ConflictException('Transport rate approval was completed by another request');
      const updated = await tx.fulfillmentRate.findUniqueOrThrow({ where: { id: rate.id } });
      await tx.auditLog.create({ data: { companyId, actorUserId: actor, action: 'FULFILLMENT_RATE_APPROVED', entityType: 'FulfillmentRate', entityId: rate.id, previousValues: { approvedAt: null, approvedById: null }, newValues: { approvedAt: now.toISOString(), reason: reason.trim() }, occurredAt: now } });
      return updated;
    });
  }
}
