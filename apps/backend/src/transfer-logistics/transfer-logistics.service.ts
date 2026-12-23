import { createReceiptDamage, damageStockInclude } from '../damage-waste/damage-stock.js';
import { damagePermissions } from '../damage-waste/damage-rules.js';
import { tracePermissions } from '../traceability/traceability-policy.js';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import {
  AuthorizationService,
  type PermissionScope,
} from '../auth/authorization.service.js';
import { activeWorkflow } from '../approvals/workflows.service.js';
import { submitApproval } from '../approvals/approval-engine.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type {
  Prisma,
  TransferLogisticsEventType,
  TransferStatus,
} from '../generated/prisma/client.js';
import {
  inventoryLocationScope,
  stockLocationFilters,
} from '../inventory-locations/inventory-location-scope.js';
import { quantity, sum, zero } from '../inventory/inventory-quantities.js';
import { loadMatchingItem } from '../material-matching/matching-eligibility.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { auditProject } from '../projects/project-audit.js';
import {
  choice,
  fields,
  optionalText,
  pagination,
  uuid,
} from '../projects/project-input.js';
import {
  assertProjectOperations,
  databaseCode,
  locationAcceptsActivity,
  serializable,
} from '../projects/project-policy.js';
import {
  TransferRouteProvider,
  TransferSourcePlanner,
  type Position,
  type Route,
} from './logistics-planner.js';
import {
  compatibleMaterial,
  dispatchBlocker,
  logisticsLocation,
  protectsUrgentDemand,
  dispatchReservedStock,
  receiveTransitStock,
  reservationDetails,
  transferLineDetails,
  updateRequestFulfillment,
  type Location,
} from './logistics-stock.js';
import {
  actions,
  allowedActions,
  assertAction,
  demoElapsed,
  tracking,
  trackingEstimate,
} from './logistics-tracking.js';
import {
  assertDriver,
  logisticsPermissions as permissions,
  notifyApprovers,
} from './logistics-authorization.js';
import {
  parseGps,
  parsePosition,
  routeProjection,
  withinArrival,
} from './route-progress.js';

const read = 'reservation.read';
const plan = 'reservation.create';
const execute = 'stock_movement.create';
type Grants = Awaited<ReturnType<AuthorizationService['grants']>>;
const latestFirst = [{ occurredAt: 'desc' }, { id: 'desc' }] as const;
const positionTypes = ['LIVE_LOCATION', 'MANUAL_LOCATION'] as const;

const shipmentDetails = {
  sourceLocation: { include: logisticsLocation },
  destinationLocation: { include: logisticsLocation },
  logistics: {
    include: {
      events: { orderBy: [...latestFirst], take: 50 },
      driver: { select: { id: true, firstName: true, lastName: true } },
      approvalRequest: {
        select: {
          id: true,
          status: true,
          executionStatus: true,
          requestedById: true,
        },
      },
    },
  },
  transferItems: { include: transferLineDetails },
} satisfies Prisma.TransferInclude;

function describeLocation(location: Location) {
  const place = location.site ?? location.warehouse;
  return {
    id: location.id,
    name: place?.name ?? 'Unknown location',
    project: place?.project?.name ?? null,
    kind: location.site ? 'Site' : 'Warehouse',
    address: place?.address ?? null,
  };
}

function validScope(location: Location) {
  try {
    return inventoryLocationScope(location);
  } catch (error) {
    if (error instanceof ForbiddenException) return null;
    throw error;
  }
}

@Injectable()
export class TransferLogisticsService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private delayTimer?: ReturnType<typeof setInterval>;
  constructor(
    private readonly db: PrismaService,
    private readonly auth: AuthorizationService,
    private readonly routes: TransferRouteProvider,
    private readonly planner: TransferSourcePlanner,
    private readonly notifications: NotificationsService,
  ) {}

  private async resolveVerifiedRoute(
    tx: Prisma.TransactionClient,
    companyId: string,
    source: Location,
    destinationSite: { id: string; latitude: Prisma.Decimal | null; longitude: Prisma.Decimal | null },
  ) {
    const verified = {
      companyId,
      verifiedAt: { not: null },
      verifiedById: { not: null },
      revokedAt: null,
    };
    const [origin, destination] = await Promise.all([
      tx.fulfillmentLocation.findFirst({
        where: {
          ...verified,
          OR: [
            ...(source.siteId ? [{ siteId: source.siteId }] : []),
            ...(source.warehouseId ? [{ warehouseId: source.warehouseId }] : []),
            { inventoryLocationId: source.id },
          ],
        },
        select: { latitude: true, longitude: true },
      }),
      tx.fulfillmentLocation.findFirst({
        where: { ...verified, siteId: destinationSite.id },
        select: { latitude: true, longitude: true },
      }),
    ]);
    return this.routes.resolve(
      origin ?? source.site ?? source.warehouse,
      destination ?? destinationSite,
    );
  }

  private grants(
    actor: string,
    tx: Prisma.TransactionClient,
    companyId?: string,
  ) {
    return this.auth.grants(
      actor,
      [
        read,
        plan,
        execute,
        permissions.receive,
        permissions.driver,
        permissions.demo,
        damagePermissions.read,
        damagePermissions.report,
        tracePermissions.read,
        tracePermissions.scan,
      ],
      tx,
      companyId,
    );
  }

  private has(grants: Grants, code: string, ...scopes: PermissionScope[]) {
    return scopes.every((scope) =>
      grants.some(
        (grant) => grant.code === code && this.auth.applies(grant, scope),
      ),
    );
  }

  async list(actor: string, query: Record<string, unknown>) {
    const { page, pageSize, skip } = pagination(query);
    return this.db.$transaction(
      async (tx) => {
        const grants = (await this.grants(actor, tx)).filter(
          (grant) => grant.code === read,
        );
        const where: Prisma.MaterialRequestItemWhereInput = {
          OR: [...new Set(grants.map((grant) => grant.companyId))].map(
            (companyId) => {
              const scopes = grants.filter(
                (grant) => grant.companyId === companyId,
              );
              return {
                request: {
                  companyId,
                  OR: scopes.map(({ projectId, siteId }) => ({
                    companyId,
                    projectId,
                    siteId,
                  })),
                },
                reservations: {
                  some: {
                    OR: [
                      { status: 'ACTIVE' },
                      {
                        transferItems: {
                          some: { transfer: { logistics: { isNot: null } } },
                        },
                      },
                    ],
                    inventoryStock: {
                      location: { OR: stockLocationFilters(scopes) },
                    },
                  },
                },
              };
            },
          ),
        };
        const [rows, total] = await Promise.all([
          tx.materialRequestItem.findMany({
            where,
            skip,
            take: pageSize,
            orderBy: [{ request: { createdAt: 'desc' } }, { id: 'asc' }],
            select: {
              id: true,
              requestedQuantity: true,
              unit: true,
              material: { select: { name: true } },
              request: {
                select: {
                  notes: true,
                  site: {
                    select: { name: true, project: { select: { name: true } } },
                  },
                },
              },
            },
          }),
          tx.materialRequestItem.count({ where }),
        ]);
        return {
          page,
          pageSize,
          total,
          items: rows.map((row) => ({
            id: row.id,
            material: row.material.name,
            requestedQuantity: row.requestedQuantity,
            unit: row.unit,
            requestName: row.request.notes,
            destination: row.request.site.name,
            project: row.request.site.project.name,
          })),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  private async context(
    tx: Prisma.TransactionClient,
    actor: string,
    requestItemId: string,
  ) {
    const item = await loadMatchingItem(tx, requestItemId);
    const { companyId, projectId, siteId } = item.request;
    const scope = { companyId, projectId, siteId };
    const grants = await this.grants(actor, tx, companyId);
    if (
      !this.has(grants, read, scope) &&
      !this.has(grants, permissions.receive, scope)
    )
      throw new ForbiddenException(
        'Reservation read access is required at the destination',
      );
    const site = await tx.site.findFirst({
      where: { id: siteId, projectId, project: { companyId } },
      include: {
        project: { select: { name: true } },
        inventoryLocations: { include: logisticsLocation },
      },
    });
    if (!site) throw new ForbiddenException('Invalid destination scope');
    const location = site.inventoryLocations;
    const destination =
      location && validScope(location)?.companyId === companyId
        ? location
        : null;
    return { item, companyId, scope, grants, site, destination };
  }

  async workspace(actor: string, id: string) {
    return this.db.$transaction(
      async (tx) => {
        const { item, companyId, scope, grants, site, destination } =
          await this.context(tx, actor, id);
        const locations = stockLocationFilters(
          grants.filter((g) => g.code === read),
        );
        const [reservations, transfers] = await Promise.all([
          tx.reservation.findMany({
            where: {
              requestItemId: id,
              status: 'ACTIVE',
              inventoryStock: { location: { companyId, OR: locations } },
            },
            include: reservationDetails,
          }),
          tx.transfer.findMany({
            where: {
              companyId,
              sourceLocation: { OR: locations },
              // An item is always inspected in its current verified destination scope.
              destinationLocation: {
                companyId,
                siteId: site.id,
                warehouseId: null,
              },
              logistics: { isNot: null },
              transferItems: { some: { reservation: { requestItemId: id } } },
            },
            orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
            select: {
              id: true,
              status: true,
              sourceLocation: { include: logisticsLocation },
              transferItems: { select: { plannedQuantity: true } },
            },
          }),
        ]);
        const now = new Date();
        const compatible = compatibleMaterial(item);
        const protectedLocations = new Map<string, Promise<boolean>>();
        const candidates = await Promise.all(
          reservations.flatMap((row) => {
            const { location, batch } = row.inventoryStock;
            const sourceScope = validScope(location);
            if (!sourceScope || !this.has(grants, read, sourceScope)) return [];
            return [
              this.candidate(
                tx,
                row,
                item,
                destination,
                compatible,
                now,
                protectedLocations,
                this.has(grants, plan, scope, sourceScope),
              ).then(async (result) => ({
                ...result,
                id: row.id,
                location: describeLocation(location),
                quantity: row.quantity,
                batchCode: batch.batchCode,
                confirmed: !!row.matchConfirmationId,
                route: await this.resolveVerifiedRoute(tx, companyId, location, site),
                expiresAt:
                  [row.expiresAt, batch.expiresAt]
                    .filter((date): date is Date => !!date)
                    .sort((a, b) => +a - +b)[0] ?? null,
                cost: null,
              })),
            ];
          }),
        );
        const commitment = await tx.reservation.aggregate({
          where: {
            requestItemId: id,
            status: { in: ['CONSUMED', 'IN_TRANSIT'] },
          },
          _sum: { quantity: true },
        });
        const remaining = item.requestedQuantity.minus(
          commitment._sum.quantity ?? zero,
        );
        const eligible = this.planner.rank(
          candidates.filter((row) => !row.blocker),
          remaining,
        );
        const recommendations = this.planner.recommend(eligible, remaining);
        return {
          id,
          requestName: item.request.notes,
          material: item.material.name,
          unit: item.unit,
          requestedQuantity: item.requestedQuantity,
          recommendationType: 'Local logistics recommendation',
          recommendations,
          canCreateDemo:
            process.env.TRANSFER_DEMO_ENABLED === 'true' &&
            this.has(grants, permissions.demo, scope),
          reservedQuantity: sum(
            candidates
              .filter((row) => !row.reservationExpired)
              .map((row) => row.quantity),
          ),
          destination: destination
            ? describeLocation(destination)
            : {
                id: null,
                name: site.name,
                project: site.project.name,
                kind: 'Site',
                address: site.address,
              },
          sources: [
            ...eligible,
            ...candidates
              .filter((row) => row.blocker)
              .sort((a, b) => a.id.localeCompare(b.id)),
          ],
          recommendedSourceId: recommendations[0]?.id ?? null,
          transfers: transfers
            .filter((row) => validScope(row.sourceLocation))
            .map((row) => ({
              id: row.id,
              status: row.status,
              source: describeLocation(row.sourceLocation),
              quantity: sum(
                row.transferItems.map((line) => line.plannedQuantity),
              ),
            })),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  private async candidate(
    tx: Prisma.TransactionClient,
    row: Prisma.ReservationGetPayload<{ include: typeof reservationDetails }>,
    item: Awaited<ReturnType<typeof loadMatchingItem>>,
    destination: Location | null,
    compatible: boolean,
    now: Date,
    protectedLocations: Map<string, Promise<boolean>>,
    canPlan: boolean,
  ) {
    let blocker = dispatchBlocker(row, item, destination, compatible, now);
    const location = row.inventoryStock.location;
    if (!blocker) {
      let protectedDemand = protectedLocations.get(location.id);
      if (!protectedDemand) {
        protectedDemand = protectsUrgentDemand(tx, item, location, now);
        protectedLocations.set(location.id, protectedDemand);
      }
      if (await protectedDemand)
        blocker = 'Urgent demand at the source must be covered first';
    }
    return {
      blocker,
      canPlan: canPlan && !blocker,
      reservationExpired: !!row.expiresAt && row.expiresAt <= now,
    };
  }

  async create(actor: string, id: string, input: unknown) {
    const body = fields(input, ['reservationId', 'quantity', 'demo']);
    if (body.demo !== undefined && typeof body.demo !== 'boolean')
      throw new BadRequestException('Invalid demo selection');
    const reservationId = uuid(body.reservationId, 'reservationId');
    const amount = quantity(body.quantity);
    return serializable(this.db, async (tx) => {
      const { item, companyId, scope, grants, site, destination } =
        await this.context(tx, actor, id);
      const row = await tx.reservation.findFirst({
        where: { id: reservationId, requestItemId: id },
        include: reservationDetails,
      });
      if (!row)
        throw new NotFoundException(
          'Reservation not found for this request item',
        );
      const { location, batchId } = row.inventoryStock;
      const sourceScope = validScope(location);
      if (
        !sourceScope ||
        sourceScope.companyId !== companyId ||
        ![read, plan].every((code) =>
          this.has(grants, code, sourceScope, scope),
        )
      )
        throw new ForbiddenException(
          'Transfer planning requires reservation access at both locations in the same company',
        );
      const now = new Date();
      const { blocker } = await this.candidate(
        tx,
        row,
        item,
        destination,
        compatibleMaterial(item),
        now,
        new Map(),
        true,
      );
      if (blocker || !destination)
        throw new ConflictException(blocker ?? 'Destination is unavailable');
      if (amount.gt(row.quantity))
        throw new ConflictException(
          'Transfer quantity exceeds the active reservation',
        );
      if (
        body.demo &&
        (process.env.TRANSFER_DEMO_ENABLED !== 'true' ||
          !this.has(grants, permissions.demo, sourceScope, scope))
      )
        throw new ForbiddenException(
          'Demo simulation is unavailable for these scopes',
        );
      const route = await this.resolveVerifiedRoute(tx, companyId, location, site);
      const transfer = await tx.transfer.create({
        data: {
          companyId,
          sourceLocationId: location.id,
          destinationLocationId: destination.id,
          requestedAt: now,
          requestedById: actor,
          status: 'DRAFT',
          transferItems: {
            create: { reservationId, batchId, plannedQuantity: amount },
          },
          logistics: {
            create: {
              route,
              demoAllowed: body.demo === true,
              accountingVersion: 2,
              events: {
                create: {
                  type: 'PLANNED',
                  actorUserId: actor,
                  occurredAt: now,
                },
              },
            },
          },
        },
      });
      await this.auditState(tx, actor, transfer, [sourceScope, scope]);
      return this.present(await this.load(tx, actor, transfer.id), tx, now);
    });
  }

  private async load(
    tx: Prisma.TransactionClient,
    actor: string,
    id: string,
    driverView = false,
  ) {
    const transfer = await tx.transfer.findUnique({
      where: { id },
      include: shipmentDetails,
    });
    if (!transfer?.logistics || transfer.transferItems.length !== 1)
      throw new NotFoundException('Shipment not found');
    const [line] = transfer.transferItems;
    const request = line.reservation.requestItem.request;
    const source = validScope(transfer.sourceLocation);
    const destination = validScope(transfer.destinationLocation);
    const grants = await this.grants(actor, tx, transfer.companyId);
    if (
      !source ||
      !destination ||
      !source.projectId ||
      source.companyId !== transfer.companyId ||
      destination.companyId !== transfer.companyId ||
      request.companyId !== transfer.companyId ||
      request.projectId !== destination.projectId ||
      request.siteId !== destination.siteId ||
      line.reservation.inventoryStock.locationId !==
        transfer.sourceLocationId ||
      line.reservation.inventoryStock.batchId !== line.batchId ||
      transfer.sourceLocationId === transfer.destinationLocationId
    )
      throw new NotFoundException('Shipment not found');
    const canReceive =
      this.has(grants, permissions.receive, destination) ||
      (this.has(grants, read, destination) &&
        this.has(grants, execute, source, destination));
    const driver =
      transfer.logistics.driverId === actor &&
      this.has(grants, permissions.driver, source, destination);
    if (
      driverView
        ? !driver
        : !this.has(grants, read, source, destination) &&
          !(
            canReceive &&
            (transfer.dispatchedAt || transfer.status === 'COMPLETED')
          )
    )
      throw new NotFoundException('Shipment not found');
    return {
      transfer,
      logistics: transfer.logistics,
      line,
      source,
      destination,
      canExecute: this.has(grants, execute, source, destination),
      canReceive,
      driverView,
      canScanSource: [tracePermissions.read, tracePermissions.scan].every(code => this.has(grants, code, source)),
      canScanDestination: [tracePermissions.read, tracePermissions.scan].every(code => this.has(grants, code, destination)),
      canReadDamage: !driverView && this.has(grants, damagePermissions.read, destination),
      canLinkDamage: !driverView && this.has(grants, damagePermissions.report, destination),
      canDemo:
        transfer.logistics.demoAllowed &&
        process.env.TRANSFER_DEMO_ENABLED === 'true' &&
        this.has(grants, permissions.demo, source, destination),
    };
  }

  private async present(
    data: Awaited<ReturnType<TransferLogisticsService['load']>>,
    tx: Prisma.TransactionClient,
    now: Date,
  ) {
    const {
      transfer,
      logistics,
      line,
      canExecute,
      canReceive,
      driverView,
      canDemo,
      canReadDamage,
      canLinkDamage,
    } = data;
    const route = logistics.route as unknown as Route;
    const latest =
      logistics.events.find((event) =>
        positionTypes.some((type) => event.type === type),
      ) ??
      (await tx.transferLogisticsEvent.findFirst({
        where: { transferId: transfer.id, type: { in: [...positionTypes] } },
        orderBy: [...latestFirst],
      }));
    const current = tracking(logistics, route, latest, now);
    const inTransit = transfer.status === 'IN_TRANSIT';
    const mayReceive = ['ARRIVED', 'PARTIALLY_RECEIVED'].includes(
      transfer.status,
    );
    const arrived = mayReceive || transfer.status === 'COMPLETED';
    const { stale, ...estimate } = trackingEstimate(
      current,
      route,
      now,
      transfer.dispatchedAt,
      arrived,
      inTransit,
    );
    const item = line.reservation.requestItem;
    const damageReceipts = canReadDamage && line.receivedDamagedQuantity.gt(0)
      ? await tx.transferReceipt.findMany({
          where: { transferId: transfer.id, damagedQuantity: { gt: 0 } },
          select: { id: true, receivedAt: true, damagedQuantity: true, damageReport: { select: { id: true, reportCode: true } } },
          orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
          take: 30,
        })
      : [];
    const summary = {
      id: transfer.id,
      material: item.material.name,
      unit: item.unit,
      status: transfer.status,
      quantity: line.plannedQuantity,
      source: describeLocation(transfer.sourceLocation),
      destination: describeLocation(transfer.destinationLocation),
      route,
      tracking: { ...current, stale },
      ...estimate,
      plannedArrivalAt: logistics.expectedArrivalAt,
      arrivalSource: logistics.arrivalSource,
      demoShipment: logistics.demoAllowed,
    };
    if (driverView) {
      return {
        ...summary,
        canStartTrip: transfer.status === 'READY_TO_DISPATCH',
        canTrack: inTransit && !logistics.demoAllowed,
      };
    }
    const actions = canExecute
      ? allowedActions(
          transfer.status,
          route.path.length >= 2,
          logistics,
          now,
        ).filter(
          (action) =>
            action !== 'COMPLETE' &&
            (canDemo || !action.includes('DEMO')) &&
            (action !== 'DISPATCH' || !logistics.driverId),
        )
      : [];
    const accounted = line.receivedQuantity
      .plus(line.receivedDamagedQuantity)
      .plus(line.receivedQuarantinedQuantity);
    return {
      ...summary,
      requestItemId: item.id,
      requestedQuantity: item.requestedQuantity,
      reservedQuantity: line.reservation.quantity,
      batchCode: line.reservation.inventoryStock.batch.batchCode,
      dispatchedQuantity: line.dispatchedQuantity,
      inTransitQuantity: line.dispatchedQuantity.minus(accounted),
      receivedQuantity: line.receivedQuantity,
      receivedDamagedQuantity: line.receivedDamagedQuantity,
      damageReceipts,
      canLinkDamage,
      receivedQuarantinedQuantity: line.receivedQuarantinedQuantity,
      actions,
      canReportPosition: canExecute && inTransit,
      canReceive: canReceive && mayReceive,
      scanHref: !driverView && (mayReceive ? canReceive && data.canScanDestination :
        canExecute && transfer.status === 'READY_TO_DISPATCH' && data.canScanSource)
        ? '/traceability?shipment=' + transfer.id + '&operation=' + (mayReceive ? 'RECEIPT' : 'DISPATCH') : null,
      canAssignDriver:
        canExecute &&
        ['DRAFT', 'APPROVED', 'READY_TO_DISPATCH'].includes(transfer.status),
      driver: logistics.driver,
      approval: logistics.approvalRequest,
      events: logistics.events.map(({ id, type, occurredAt }) => ({
        id,
        type,
        occurredAt,
      })),
    };
  }

  private snapshot(actor: string, id: string, driverView: boolean) {
    return this.db.$transaction(
      async (tx) =>
        this.present(
          await this.load(tx, actor, id, driverView),
          tx,
          new Date(),
        ),
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async detail(actor: string, id: string, driverView = false) {
    const shipment = await this.snapshot(actor, id, driverView);
    const { position, updatedAt, routeMatch, stale, mode } = shipment.tracking;
    const destination = shipment.route.destination;
    if (
      shipment.status !== 'IN_TRANSIT' ||
      mode !== 'LIVE' ||
      stale ||
      !position ||
      !updatedAt ||
      !destination ||
      (routeMatch !== 'OFF_ROUTE' && routeMatch !== 'ROUTE_UNAVAILABLE')
    )
      return shipment;
    // Road estimation is read-only and runs after authorization and the DB transaction.
    const route = await this.routes.remaining(
      id,
      position,
      destination,
      updatedAt,
    );
    if (!route || Date.now() - +updatedAt > 30_000) return shipment;
    return {
      ...shipment,
      remainingDistanceKm: route.distanceKm,
      remainingSeconds: Math.ceil(route.durationSeconds),
      estimatedArrivalAt: new Date(
        +route.observedAt + route.durationSeconds * 1000,
      ),
      estimateBasis: 'LIVE_ROAD' as const,
    };
  }

  async driverList(actor: string) {
    const rows = await this.db.transferLogistics.findMany({
      where: { driverId: actor },
      orderBy: { transfer: { requestedAt: 'desc' } },
      take: 50,
      select: { transferId: true },
    });
    const items = [];
    for (const { transferId } of rows) {
      try {
        items.push(await this.snapshot(actor, transferId, true));
      } catch (error) {
        if (!(error instanceof NotFoundException)) throw error;
      }
    }
    return items;
  }

  async drivers(actor: string, id: string) {
    return this.db.$transaction(async (tx) => {
      const data = await this.load(tx, actor, id);
      if (!data.canExecute)
        throw new ForbiddenException(
          'Transfer management permission is required',
        );
      const ids = await this.notifications.recipients(
        tx,
        [data.source, data.destination],
        [permissions.driver],
      );
      return tx.user.findMany({
        where: { id: { in: ids }, status: 'ACTIVE' },
        select: { id: true, firstName: true, lastName: true },
        orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
      });
    });
  }

  async assign(actor: string, id: string, input: unknown) {
    const value = fields(input, ['driverId']).driverId;
    const driverId = value === null ? null : uuid(value, 'driverId');
    return serializable(this.db, async (tx) => {
      const data = await this.load(tx, actor, id);
      const { transfer, logistics, source, destination } = data;
      if (!data.canExecute)
        throw new ForbiddenException(
          'Transfer management permission is required',
        );
      if (!['DRAFT', 'APPROVED', 'READY_TO_DISPATCH'].includes(transfer.status))
        throw new ConflictException(
          'Driver assignment is locked after dispatch or during approval',
        );
      if (driverId === logistics.driverId)
        return this.present(data, tx, new Date());
      if (driverId)
        await assertDriver(this.auth, tx, driverId, [source, destination]);
      await tx.transferLogistics.update({
        where: { transferId: id },
        data: { driverId },
      });
      const event = await this.event(
        tx,
        id,
        actor,
        'DRIVER_ASSIGNED',
        new Date(),
      );
      await this.auditState(
        tx,
        actor,
        { ...transfer, driverId },
        [source, destination],
        transfer.status,
      );
      if (logistics.driverId)
        await this.notifyDriver(
          tx,
          data,
          logistics.driverId,
          'TRANSFER_UNASSIGNED',
          event.id,
        );
      if (driverId && transfer.status === 'READY_TO_DISPATCH')
        await this.notifyDriver(tx, data, driverId, 'TRANSFER_READY', event.id);
      return this.present(await this.load(tx, actor, id), tx, new Date());
    });
  }

  async startTrip(actor: string, id: string) {
    return serializable(this.db, async (tx) => {
      const data = await this.load(tx, actor, id, true);
      if (data.transfer.status === 'IN_TRANSIT')
        return this.present(data, tx, new Date());
      const manager = data.logistics.preparedById;
      if (!manager)
        throw new ConflictException(
          'A manager must prepare this shipment first',
        );
      for (const scope of [data.source, data.destination])
        await this.auth.assertPermission(manager, execute, scope, tx);
      await this.dispatch(tx, data, actor, new Date());
      return this.present(await this.load(tx, actor, id, true), tx, new Date());
    });
  }

  private async receiptCapacity(
    tx: Prisma.TransactionClient, data: Awaited<ReturnType<TransferLogisticsService['load']>>,
  ) {
    const { transfer, line, source, destination } = data;
    if (!['ARRIVED', 'PARTIALLY_RECEIVED'].includes(transfer.status))
      throw new ConflictException('The shipment is not awaiting receipt');
    if (!locationAcceptsActivity(transfer.destinationLocation))
      throw new ConflictException('Destination cannot receive inventory');
    await assertProjectOperations(tx, [source.projectId, destination.projectId], 'settle');
    return line.dispatchedQuantity.minus(line.receivedQuantity)
      .minus(line.receivedDamagedQuantity).minus(line.receivedQuarantinedQuantity);
  }

  async traceabilityContext(
    tx: Prisma.TransactionClient, actor: string, id: string, scanType: 'DISPATCH' | 'RECEIPT' | 'TRANSFER',
  ) {
    let data: Awaited<ReturnType<TransferLogisticsService['load']>>;
    try { data = await this.load(tx, actor, id); }
    catch (error) {
      if (!(error instanceof NotFoundException) || scanType === 'RECEIPT') throw error;
      data = await this.load(tx, actor, id, true);
    }
    const { line, transfer, logistics, source, destination } = data;
    const receiving = scanType === 'RECEIPT' || (scanType === 'TRANSFER' && ['ARRIVED', 'PARTIALLY_RECEIVED'].includes(transfer.status));
    if (receiving ? !data.canReceive : !data.canExecute && !data.driverView)
      throw new NotFoundException('Shipment not found');
    if (!receiving && !data.driverView && logistics.driverId && logistics.driverId !== actor)
      throw new ConflictException('Use the assigned driver workflow to start this trip');
    if (!receiving && data.driverView) {
      if (!logistics.preparedById) throw new ConflictException('A manager must prepare this shipment first');
      for (const scope of [source, destination])
        await this.auth.assertPermission(logistics.preparedById, execute, scope, tx);
    }
    return {
      batchId: line.batchId, materialId: line.reservation.requestItem.materialId,
      sourceStockId: line.reservation.inventoryStockId,
      sourceLocationId: transfer.sourceLocationId, destinationLocationId: transfer.destinationLocationId,
      scope: receiving ? destination : source, receiving,
      href: data.driverView ? '/driver?shipment=' + id : '/transfer-logistics/' + line.reservation.requestItemId + '?shipment=' + id,
      check: async (now: Date) => {
        if (receiving) {
          const remaining = await this.receiptCapacity(tx, data);
          if (remaining.lte(0) || (logistics.accountingVersion !== 1 &&
            (line.reservation.status !== 'IN_TRANSIT' || !line.reservation.quantity.eq(remaining))))
            throw new ConflictException('No eligible shipment quantity remains for receipt');
        } else await this.assertDispatchReady(tx, data, now);
      },
    };
  }

  private async validateDispatch(
    tx: Prisma.TransactionClient,
    data: Awaited<ReturnType<TransferLogisticsService['load']>>,
    now: Date,
  ) {
    const { transfer, line, source, destination } = data;
    const reservation = line.reservation;
    const item = reservation.requestItem;
    await assertProjectOperations(
      tx,
      [source.projectId, destination.projectId],
      'initiate',
    );
    const blocker = dispatchBlocker(
      reservation,
      item,
      transfer.destinationLocation,
      compatibleMaterial(item),
      now,
      transfer.id,
    );
    if (blocker) throw new ConflictException(blocker);
    if (line.plannedQuantity.gt(reservation.quantity))
      throw new ConflictException(
        'Reservation quantity no longer covers this shipment',
      );
    if (await protectsUrgentDemand(tx, item, transfer.sourceLocation, now))
      throw new ConflictException(
        'Urgent demand at the source must be covered first',
      );
  }

  private async setState(
    tx: Prisma.TransactionClient,
    data: Awaited<ReturnType<TransferLogisticsService['load']>>,
    actor: string,
    status: TransferStatus,
    event: TransferLogisticsEventType,
    now: Date,
  ) {
    const { transfer, source, destination } = data;
    const updated = await tx.transfer.update({
      where: { id: transfer.id },
      data: {
        status,
        dispatchedAt: status === 'IN_TRANSIT' ? now : undefined,
        completedAt: status === 'COMPLETED' ? now : undefined,
      },
    });
    const recorded = await this.event(tx, transfer.id, actor, event, now);
    await this.auditState(
      tx,
      actor,
      updated,
      [source, destination],
      transfer.status,
    );
    return recorded;
  }

  private async assertDispatchReady(
    tx: Prisma.TransactionClient,
    data: Awaited<ReturnType<TransferLogisticsService['load']>>,
    now: Date,
  ) {
    const { transfer, logistics, source, destination } = data;
    if (transfer.status !== 'READY_TO_DISPATCH')
      throw new ConflictException('The shipment is not ready for dispatch');
    const workflow = await activeWorkflow(tx, transfer.companyId, 'TRANSFER');
    if (
      (workflow || source.projectId !== destination.projectId) &&
      (logistics.approvalRequest?.status !== 'APPROVED' ||
        logistics.approvalRequest.executionStatus !== 'EXECUTED')
    )
      throw new ConflictException(
        'Complete the required transfer approval before dispatch',
      );
    await this.validateDispatch(tx, data, now);
  }

  private async dispatch(
    tx: Prisma.TransactionClient,
    data: Awaited<ReturnType<TransferLogisticsService['load']>>,
    actor: string,
    now: Date,
  ) {
    const { transfer, logistics, line } = data;
    await this.assertDispatchReady(tx, data, now);
    await dispatchReservedStock(
      tx,
      actor,
      transfer.id,
      line.reservation,
      line.plannedQuantity,
    );
    await tx.transferItem.update({
      where: { id: line.id },
      data: { dispatchedQuantity: line.plannedQuantity },
    });
    const route = logistics.route as unknown as Route;
    const seconds =
      route.durationSeconds ??
      (route.travelMinutes === null ? null : route.travelMinutes * 60);
    await tx.transferLogistics.update({
      where: { transferId: transfer.id },
      data: {
        accountingVersion: 2,
        expectedArrivalAt:
          seconds === null ? null : new Date(+now + seconds * 1000),
      },
    });
    await this.setState(tx, data, actor, 'IN_TRANSIT', 'DISPATCHED', now);
    await this.notifyManagers(tx, data, 'TRANSFER_STARTED', 'started');
  }

  async act(actor: string, id: string, input: unknown) {
    const action = choice(fields(input, ['action']).action, 'action', actions);
    return serializable(this.db, async (tx) => {
      const data = await this.load(tx, actor, id);
      const { transfer, logistics, source, destination } = data;
      if (!data.canExecute)
        throw new ForbiddenException(
          'Transfer management permission is required',
        );
      if (action === 'COMPLETE')
        throw new BadRequestException(
          'Record actual usable and damaged quantities in a receipt',
        );
      if (action.includes('DEMO') && !data.canDemo)
        throw new ForbiddenException(
          'Simulation is restricted to authorized demo shipments',
        );
      const now = new Date();
      if (
        (action === 'READY' &&
          ['PENDING_APPROVAL', 'READY_TO_DISPATCH'].includes(
            transfer.status,
          )) ||
        (action === 'DISPATCH' &&
          transfer.status === 'IN_TRANSIT' &&
          !logistics.driverId) ||
        (['ARRIVE', 'DEMO_ARRIVE'].includes(action) &&
          ['ARRIVED', 'PARTIALLY_RECEIVED', 'COMPLETED'].includes(
            transfer.status,
          )) ||
        (action === 'CANCEL' && transfer.status === 'CANCELLED')
      )
        return this.present(data, tx, now);
      assertAction(
        action,
        transfer.status,
        logistics.route as unknown as Route,
        logistics,
        now,
      );
      if (action === 'READY') {
        await this.validateDispatch(tx, data, now);
        if (!logistics.approvalRequestId) {
          const approval = await submitApproval(
            tx,
            {
              type: 'TRANSFER',
              id,
              requesterId: actor,
              scopes: [source, destination],
            },
            {},
          );
          if (approval) {
            await tx.transferLogistics.update({
              where: { transferId: id },
              data: { approvalRequestId: approval.id },
            });
            await this.setState(
              tx,
              data,
              actor,
              'PENDING_APPROVAL',
              'APPROVAL_REQUESTED',
              now,
            );
            await notifyApprovers(
              this.notifications,
              tx,
              [source, destination],
              approval,
            );
            return this.present(await this.load(tx, actor, id), tx, now);
          }
        }
        if (
          source.projectId !== destination.projectId &&
          !logistics.approvalRequestId
        )
          throw new ConflictException(
            'Configure a transfer approval workflow for inter-project dispatch',
          );
        if (
          logistics.approvalRequestId &&
          logistics.approvalRequest?.executionStatus !== 'EXECUTED'
        )
          throw new ConflictException(
            'The transfer approval must be completed',
          );
        await tx.transferLogistics.update({
          where: { transferId: id },
          data: { preparedById: actor },
        });
        await this.setState(tx, data, actor, 'READY_TO_DISPATCH', 'READY', now);
        if (logistics.driverId)
          await this.notifyDriver(
            tx,
            data,
            logistics.driverId,
            'TRANSFER_READY',
            'ready',
          );
      } else if (action === 'DISPATCH') {
        if (logistics.driverId)
          throw new ConflictException(
            'The assigned driver starts this shipment from the Driver Dashboard',
          );
        await this.dispatch(tx, data, actor, now);
      } else {
        await assertProjectOperations(
          tx,
          [source.projectId, destination.projectId],
          'settle',
        );
        if (action === 'CANCEL') {
          await this.setState(tx, data, actor, 'CANCELLED', 'CANCELLED', now);
          await this.notifyManagers(
            tx,
            data,
            'TRANSFER_CANCELLED',
            'cancelled',
          );
          if (logistics.driverId)
            await this.notifyDriver(
              tx,
              data,
              logistics.driverId,
              'TRANSFER_CANCELLED',
              'cancelled',
            );
        } else if (action === 'ARRIVE' || action === 'DEMO_ARRIVE') {
          await this.arrive(
            tx,
            data,
            actor,
            action === 'DEMO_ARRIVE' ? 'DEMO' : 'MANUAL',
            now,
          );
        } else {
          await tx.transferLogistics.update({
            where: { transferId: id },
            data: {
              demoStartedAt: action === 'START_DEMO' ? now : null,
              demoElapsedMs: demoElapsed(logistics, now),
            },
          });
          await this.event(
            tx,
            id,
            actor,
            action === 'START_DEMO' ? 'DEMO_STARTED' : 'DEMO_STOPPED',
            now,
          );
        }
      }
      return this.present(await this.load(tx, actor, id), tx, now);
    });
  }

  private async arrive(
    tx: Prisma.TransactionClient,
    data: Awaited<ReturnType<TransferLogisticsService['load']>>,
    actor: string,
    source: 'GPS' | 'MANUAL' | 'DEMO',
    now: Date,
  ) {
    const { transfer, logistics } = data;
    if (transfer.status !== 'IN_TRANSIT') return;
    await tx.transferLogistics.update({
      where: { transferId: transfer.id },
      data: {
        arrivalSource: source,
        demoStartedAt: null,
        demoElapsedMs:
          logistics.demoElapsedMs === null ? null : demoElapsed(logistics, now),
      },
    });
    await this.setState(
      tx,
      data,
      actor,
      'ARRIVED',
      source === 'GPS'
        ? 'GPS_ARRIVED'
        : source === 'DEMO'
          ? 'DEMO_ARRIVED'
          : 'ARRIVED',
      now,
    );
    await this.notifyManagers(
      tx,
      data,
      source === 'DEMO' ? 'TRANSFER_DEMO_ARRIVED' : 'TRANSFER_ARRIVED',
      'arrived',
      true,
    );
  }

  async report(actor: string, id: string, input: unknown) {
    const body = fields(input, [
      'source',
      'latitude',
      'longitude',
      'accuracyMeters',
      'observedAt',
    ]);
    const mode = choice(body.source, 'position source', ['LIVE', 'MANUAL']);
    return serializable(this.db, async (tx) => {
      const now = new Date();
      const data = await this.load(tx, actor, id, mode === 'LIVE');
      const { transfer, logistics, source, destination } = data;
      if (mode === 'MANUAL' && !data.canExecute)
        throw new ForbiddenException(
          'Transfer management permission is required',
        );
      if (transfer.status !== 'IN_TRANSIT')
        throw new ConflictException(
          'Location tracking requires an active trip',
        );
      await assertProjectOperations(
        tx,
        [source.projectId, destination.projectId],
        'settle',
      );
      if (mode === 'MANUAL') {
        const position = parsePosition(body.latitude, body.longitude);
        await tx.transferLogistics.update({
          where: { transferId: id },
          data: { demoStartedAt: null, demoElapsedMs: null, geofenceCount: 0 },
        });
        await this.event(tx, id, actor, 'MANUAL_LOCATION', now, position);
      } else {
        if (logistics.demoAllowed)
          throw new ConflictException(
            'Live GPS is unavailable for a simulated shipment',
          );
        const fix = parseGps(body, now);
        const last = await tx.transferLogisticsEvent.findFirst({
          where: {
            transferId: id,
            type: 'LIVE_LOCATION',
            observedAt: { not: null },
          },
          orderBy: { observedAt: 'desc' },
        });
        if (
          !transfer.dispatchedAt ||
          fix.observedAt < transfer.dispatchedAt ||
          (last?.observedAt && fix.observedAt <= last.observedAt)
        )
          throw new ConflictException('Discarded an out-of-order GPS fix');
        if (last && +now - +last.occurredAt < 3500)
          return this.present(data, tx, now);
        const route = logistics.route as unknown as Route;
        const location = transfer.destinationLocation.site;
        const destinationPoint =
          location?.latitude != null && location.longitude != null
            ? {
                latitude: location.latitude.toNumber(),
                longitude: location.longitude.toNumber(),
              }
            : (route.destination ?? route.path.at(-1));
        const consecutive =
          last?.observedAt &&
          +now - +last.observedAt <= 30_000 &&
          +now - +last.occurredAt <= 30_000
            ? logistics.geofenceCount
            : 0;
        const geofenceCount =
          +now - +fix.observedAt <= 30_000 &&
          routeProjection(route, fix, fix.accuracyMeters).state !==
            'OFF_ROUTE' &&
          withinArrival(fix, destinationPoint)
            ? consecutive + 1
            : 0;
        await tx.transferLogistics.update({
          where: { transferId: id },
          data: { geofenceCount },
        });
        await this.event(tx, id, actor, 'LIVE_LOCATION', now, fix);
        if (geofenceCount >= 2) await this.arrive(tx, data, actor, 'GPS', now);
      }
      return this.present(
        await this.load(tx, actor, id, mode === 'LIVE'),
        tx,
        now,
      );
    });
  }

  async receipt(actor: string, id: string, input: unknown) {
    const body = fields(input, [
      'requestKey',
      'usableQuantity',
      'damagedQuantity',
      'notes',
    ]);
    const requestKey = uuid(body.requestKey, 'requestKey');
    const usable = quantity(body.usableQuantity, 'usable quantity', true);
    const damaged = quantity(body.damagedQuantity, 'damaged quantity', true);
    const notes = optionalText(body.notes, 'receipt notes', 1000) ?? null;
    if (usable.plus(damaged).lte(0))
      throw new BadRequestException('Enter a positive received quantity');
    const apply = () =>
      serializable(this.db, async (tx) => {
        const data = await this.load(tx, actor, id);
        const { transfer, line, destination } = data;
        if (!data.canReceive)
          throw new ForbiddenException(
            'Receipt requires authorization at the destination',
          );
        const prior = await tx.transferReceipt.findUnique({
          where: { transferId_requestKey: { transferId: id, requestKey } },
        });
        const now = new Date();
        if (prior) {
          if (
            prior.actorUserId !== actor ||
            !prior.usableQuantity.plus(prior.quarantinedQuantity).eq(usable) ||
            !prior.damagedQuantity.eq(damaged) ||
            prior.notes !== notes
          )
            throw new ConflictException(
              'Receipt key was used with different details',
            );
          return this.present(data, tx, now);
        }
        const remaining = await this.receiptCapacity(tx, data);
        if (usable.plus(damaged).gt(remaining))
          throw new ConflictException(
            'Receipt exceeds the quantity still in transit',
          );
        // Earlier branch builds left open shipments on the source balance. Post their dispatch once before accepting a receipt.
        let reservation = line.reservation;
        if (data.logistics.accountingVersion === 1) {
          await dispatchReservedStock(tx, actor, id, reservation, remaining);
          await tx.transferLogistics.update({
            where: { transferId: id },
            data: { accountingVersion: 2 },
          });
          reservation = (await this.load(tx, actor, id)).line.reservation;
        }
        const received = await receiveTransitStock(
          tx,
          actor,
          id,
          reservation,
          transfer.destinationLocation,
          { usable, damaged },
          remaining,
          now,
          notes,
        );
        const receipt = await tx.transferReceipt.create({
          data: {
            transferId: id,
            requestKey,
            actorUserId: actor,
            usableQuantity: received.usable,
            damagedQuantity: received.damaged,
            quarantinedQuantity: received.quarantined,
            notes,
          },
        });
        if (received.damaged.gt(0)) {
          const stock = await tx.inventoryStock.findUniqueOrThrow({
            where: { batchId_locationId: { batchId: line.batchId, locationId: transfer.destinationLocationId } },
            include: damageStockInclude,
          });
          await createReceiptDamage(tx, this.notifications, stock, receipt);
        }
        await tx.transferItem.update({
          where: { id: line.id },
          data: {
            receivedQuantity: { increment: received.usable },
            receivedDamagedQuantity: { increment: received.damaged },
            receivedQuarantinedQuantity: { increment: received.quarantined },
          },
        });
        if (received.usable.gt(0))
          await updateRequestFulfillment(
            tx,
            reservation.requestItem,
            actor,
            received.usable,
          );
        const complete = received.outstanding.isZero();
        await this.setState(
          tx,
          data,
          actor,
          complete ? 'COMPLETED' : 'PARTIALLY_RECEIVED',
          complete ? 'COMPLETED' : 'PARTIAL_RECEIPT',
          now,
        );
        await this.auditState(
          tx,
          actor,
          {
            ...transfer,
            status: complete ? 'COMPLETED' : 'PARTIALLY_RECEIVED',
            usableQuantity: received.usable,
            damagedQuantity: received.damaged,
            quarantinedQuantity: received.quarantined,
            outstanding: received.outstanding,
            notes,
          },
          [destination],
          transfer.status,
        );
        await this.notifyManagers(
          tx,
          data,
          complete ? 'TRANSFER_RECEIVED' : 'TRANSFER_PARTIAL_RECEIPT',
          requestKey,
          true,
        );
        if (received.damaged.gt(0))
          await this.notifyManagers(
            tx,
            data,
            'TRANSFER_DAMAGE_RECEIVED',
            requestKey + ':damage',
            true,
          );
        return this.present(await this.load(tx, actor, id), tx, now);
      });
    try {
      return await apply();
    } catch (error) {
      if (databaseCode(error, 'P2002')) return apply();
      throw error;
    }
  }

  private async notifyManagers(
    tx: Prisma.TransactionClient,
    data: Awaited<ReturnType<TransferLogisticsService['load']>>,
    eventType: string,
    key: string,
    destinationNotice = false,
  ) {
    const { transfer, logistics, destination, line } = data;
    const owners = [transfer.requestedById, logistics.preparedById];
    const responsible = (
      await this.notifications.recipients(
        tx,
        [data.source, destination],
        [read],
      )
    ).filter((actor) => owners.includes(actor));
    const managers = destinationNotice
      ? [
          ...(await this.notifications.recipients(
            tx,
            [destination],
            [permissions.receive],
          )),
          ...(await this.notifications.recipients(
            tx,
            [data.source, destination],
            [read, execute],
          )),
        ]
      : [];
    await this.notifications.enqueue(tx, {
      companyId: transfer.companyId,
      eventType,
      eventKey: transfer.id + ':' + key,
      resourceType: 'TRANSFER',
      resourceId: transfer.id,
      requestItemId: line.reservation.requestItemId,
      recipientIds: [...responsible, ...managers],
    });
  }

  private notifyDriver(
    tx: Prisma.TransactionClient,
    data: Awaited<ReturnType<TransferLogisticsService['load']>>,
    driverId: string,
    eventType: string,
    key: string,
  ) {
    return this.notifications.enqueue(tx, {
      companyId: data.transfer.companyId,
      eventType,
      eventKey: data.transfer.id + ':driver:' + key,
      resourceType: 'DRIVER',
      resourceId: data.transfer.id,
      recipientIds: [driverId],
    });
  }
  private event(
    tx: Prisma.TransactionClient,
    transferId: string,
    actorUserId: string,
    type: TransferLogisticsEventType,
    occurredAt: Date,
    position?: Position & { accuracyMeters?: number; observedAt?: Date },
  ) {
    return tx.transferLogisticsEvent.create({
      data: { transferId, actorUserId, type, occurredAt, ...position },
    });
  }

  private async auditState(
    tx: Prisma.TransactionClient,
    actor: string,
    transfer: {
      id: string;
      companyId: string;
      status: string;
      [key: string]: unknown;
    },
    scopes: PermissionScope[],
    previous?: string,
  ) {
    for (const projectId of new Set(scopes.map((scope) => scope.projectId))) {
      await auditProject(tx, {
        companyId: transfer.companyId,
        projectId,
        actorUserId: actor,
        entityType: 'Transfer',
        entityId: transfer.id,
        action: `TRANSFER_${transfer.status}`,
        before: previous ? { status: previous } : undefined,
        after: transfer,
      });
    }
  }

  onApplicationBootstrap() {
    if (process.env.RUN_DB_INTEGRATION === '1') return;
    this.delayTimer = setInterval(() => {
      void this.checkDelays().catch(() => undefined);
    }, 30_000);
    this.delayTimer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.delayTimer);
  }

  private async checkDelays() {
    const cutoff = new Date(Date.now() - 15 * 60_000);
    const pending = await this.db.transferLogistics.findMany({
      where: {
        demoAllowed: false,
        expectedArrivalAt: { lt: cutoff },
        delayNotifiedAt: null,
        transfer: { status: 'IN_TRANSIT' },
      },
      select: {
        transferId: true,
        transfer: { select: { requestedById: true } },
      },
      take: 20,
    });
    for (const row of pending) {
      await serializable(this.db, async (tx) => {
        const claimed = await tx.transferLogistics.updateMany({
          where: {
            transferId: row.transferId,
            delayNotifiedAt: null,
            transfer: { status: 'IN_TRANSIT' },
          },
          data: { delayNotifiedAt: new Date() },
        });
        if (!claimed.count) return;
        try {
          const data = await this.load(
            tx,
            row.transfer.requestedById,
            row.transferId,
          );
          await this.notifyManagers(tx, data, 'TRANSFER_DELAYED', 'delay');
        } catch (error) {
          if (!(error instanceof NotFoundException)) throw error;
        }
      });
    }
  }
}
