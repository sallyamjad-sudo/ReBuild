import {
  linkedDemand,
  purchasedCoverage,
} from '../project-fulfillment/commitment-balance.js';
import {
  commitmentOrders,
  uncommitted,
} from '../project-fulfillment/commitment-balance.js';
import {
  compileRequirements,
  matchingMaterial,
} from '../material-matching/technical-requirements.js';
import {
  activePlanningLocation,
  freeBalance,
  planningBatch,
  sum,
} from '../inventory/inventory-quantities.js';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AuthorizationService,
  type PermissionScope,
} from '../auth/authorization.service.js';
import { Prisma, type FulfillmentRate } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { deadlineInstant } from './deadline.js';
import { optimize, type Plan, type Source } from './fulfillment-optimizer.js';
import {
  isPoint,
  RoutingProvider,
  type Point,
  type Route,
} from './routing.provider.js';

const zero = new Prisma.Decimal(0);
type Decimal = Prisma.Decimal;
type Candidate = Source & {
  origin: Point;
  route: Route;
  rateId: string;
  purchase: Decimal;
  handling: Decimal;
  transport: Decimal;
  delivery: Decimal;
  fixedHandling: Decimal;
  offerId?: string;
};
type MapCandidate = {
  sourceId: string;
  type: Source['kind'];
  coordinates: Point;
  status: 'ELIGIBLE' | 'EXCLUDED' | 'UNVERIFIED';
  reasonCode: string | null;
};
type StoredMapCandidate = MapCandidate & {
  locationId: string;
  projectId: string | null;
  siteId: string | null;
};
type Location = {
  id: string;
  latitude: Decimal;
  longitude: Decimal;
  verifiedAt: Date | null;
  verifiedById: string | null;
  revokedAt: Date | null;
  companyId: string;
};

export type SourceOverride = {
  sourceId: string;
  exclude?: boolean;
  maxQuantity?: string;
  unitPrice?: string;
  fixedChargePerTrip?: string;
  chargePerKilometer?: string;
  readyAt?: string;
};
export type SimulationOverrides = {
  requiredQuantity?: string;
  deadline?: string;
  sources?: SourceOverride[];
};
type SourceInput = {
  id: string;
  kind: Source['kind'];
  origin: Location | null;
  maximum: Decimal;
  minimum: Decimal;
  batch: string | null;
  readyAt: Date;
  sourceScope?: PermissionScope;
  exclusionReason?: string;
  expiresAt?: Date | null;
  quotation?: {
    offerId: string;
    unitPrice: Decimal;
    handlingFee: Decimal | null;
    deliveryFee: Decimal | null;
    deliveryIncludesTransport: boolean;
    dispatchOverrideUntil: Date;
  };
};

function verifiedPoint(
  location: Location | null,
  companyId: string,
  now: Date,
): Point | null {
  if (
    !location ||
    !location.verifiedAt ||
    !location.verifiedById ||
    location.verifiedAt > now ||
    location.revokedAt ||
    location.companyId !== companyId
  )
    return null;
  const point = [location.longitude.toNumber(), location.latitude.toNumber()];
  return isPoint(point) ? point : null;
}

@Injectable()
export class TransferPurchaseOptimizationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorization: AuthorizationService,
    private readonly routing: RoutingProvider,
  ) {}

  private async canUseSource(
    userId: string,
    scope: PermissionScope,
    permission = 'optimization.run',
    db?: Prisma.TransactionClient,
  ) {
    try {
      if (db)
        await this.authorization.assertPermission(
          userId,
          permission,
          scope,
          db,
        );
      else await this.authorization.assertPermission(userId, permission, scope);
      return true;
    } catch (error) {
      if (error instanceof ForbiddenException) return false;
      throw error;
    }
  }

  async read(
    requestItemId: string,
    runId: string,
    userId: string,
    scope: PermissionScope,
  ) {
    const run = await this.prisma.optimizationRun.findFirst({
      where: {
        id: runId,
        requestItemId,
        companyId: scope.companyId,
        algorithmVersion: 'bounded-exact-v1',
        requestItem: { request: scope },
      },
      include: {
        optimizationOptions: {
          include: {
            sourceLines: {
              include: {
                inventoryStock: {
                  include: {
                    location: {
                      include: {
                        site: { include: { project: true } },
                        warehouse: { include: { project: true } },
                      },
                    },
                  },
                },
                supplierMaterialOffer: { include: { supplier: true } },
              },
            },
          },
        },
      },
    });
    if (
      !run ||
      !run.parameters ||
      typeof run.parameters !== 'object' ||
      Array.isArray(run.parameters)
    ) {
      throw new NotFoundException('Optimization run not found');
    }
    for (const option of run.optimizationOptions) {
      for (const line of option.sourceLines) {
        if (line.sourceType === 'SUPPLIER_OFFER') {
          if (
            line.supplierMaterialOffer?.supplier.companyId !== scope.companyId
          ) {
            throw new ForbiddenException('Source access required');
          }
          await this.authorization.assertPermission(
            userId,
            'optimization.read',
            { companyId: scope.companyId },
          );
          continue;
        }
        const location = line.inventoryStock?.location;
        if (
          !location ||
          location.companyId !== scope.companyId ||
          (location.site &&
            location.site.project.companyId !== scope.companyId) ||
          (location.warehouse &&
            (location.warehouse.companyId !== scope.companyId ||
              (location.warehouse.project &&
                location.warehouse.project.companyId !== scope.companyId))) ||
          Boolean(location.site) === Boolean(location.warehouse)
        ) {
          throw new ForbiddenException('Source access required');
        }
        await this.authorization.assertPermission(userId, 'optimization.read', {
          companyId: scope.companyId,
          projectId:
            location.site?.projectId ??
            (location.warehouse?.warehouseType === 'PROJECT'
              ? location.warehouse.projectId
              : undefined) ??
            undefined,
          siteId: location.site?.id,
        });
      }
    }
    const mapCandidates: MapCandidate[] = [];
    const storedPins = run.parameters.mapCandidates;
    if (Array.isArray(storedPins) && storedPins.length) {
      const references = await this.prisma.fulfillmentLocation.findMany({
        where: {
          companyId: scope.companyId,
          id: {
            in: storedPins.flatMap((pin) =>
              pin &&
              typeof pin === 'object' &&
              !Array.isArray(pin) &&
              typeof pin.locationId === 'string'
                ? [pin.locationId]
                : [],
            ),
          },
        },
        include: {
          supplier: true,
          inventoryLocation: {
            include: {
              site: { include: { project: true } },
              warehouse: { include: { project: true } },
            },
          },
        },
      });
      const locations = new Map(
        references.map((location) => [location.id, location]),
      );
      for (const pin of storedPins) {
        if (
          !pin ||
          typeof pin !== 'object' ||
          Array.isArray(pin) ||
          typeof pin.locationId !== 'string' ||
          typeof pin.sourceId !== 'string' ||
          (pin.type !== 'TRANSFER' && pin.type !== 'PURCHASE') ||
          (pin.status !== 'ELIGIBLE' &&
            pin.status !== 'EXCLUDED' &&
            pin.status !== 'UNVERIFIED') ||
          (pin.reasonCode !== null && typeof pin.reasonCode !== 'string') ||
          !isPoint(pin.coordinates)
        )
          continue;
        const storedCoordinates = pin.coordinates;
        const location = locations.get(pin.locationId);
        const coordinates = verifiedPoint(
          location ?? null,
          scope.companyId,
          new Date(),
        );
        if (
          !location ||
          !coordinates ||
          coordinates.some((value, index) => value !== storedCoordinates[index])
        )
          continue;
        const inventory = location.inventoryLocation;
        const site = inventory?.site;
        const warehouse = inventory?.warehouse;
        if (pin.type === 'PURCHASE') {
          if (
            location.supplier?.companyId !== scope.companyId ||
            inventory ||
            location.siteId ||
            location.warehouseId
          )
            continue;
        } else if (
          !inventory?.isActive ||
          inventory.companyId !== scope.companyId ||
          Boolean(site) === Boolean(warehouse) ||
          location.supplierId ||
          (location.siteId && location.siteId !== site?.id) ||
          (location.warehouseId && location.warehouseId !== warehouse?.id) ||
          (site && site.project.companyId !== scope.companyId) ||
          (warehouse &&
            (warehouse.companyId !== scope.companyId ||
              (warehouse.project &&
                warehouse.project.companyId !== scope.companyId)))
        )
          continue;
        const projectId =
          site?.projectId ??
          (warehouse?.warehouseType === 'PROJECT'
            ? warehouse.projectId
            : undefined) ??
          undefined;
        if (
          (pin.projectId ?? undefined) !== projectId ||
          (pin.siteId ?? undefined) !== site?.id ||
          !(await this.canUseSource(
            userId,
            { companyId: scope.companyId, projectId, siteId: site?.id },
            'optimization.read',
          ))
        )
          continue;
        mapCandidates.push({
          sourceId: pin.sourceId,
          type: pin.type,
          coordinates,
          status: pin.status,
          reasonCode: pin.reasonCode,
        });
      }
    }
    // A stored route can reveal the same coordinates as its pin.
    const storedPlans = run.parameters.plans;
    if (Array.isArray(storedPlans)) {
      for (const plan of storedPlans) {
        if (
          !plan ||
          typeof plan !== 'object' ||
          Array.isArray(plan) ||
          !Array.isArray(plan.shipments)
        ) {
          throw new ForbiddenException(
            'Stored route access cannot be verified',
          );
        }
        for (const shipment of plan.shipments) {
          if (
            !shipment ||
            typeof shipment !== 'object' ||
            Array.isArray(shipment) ||
            !isPoint(shipment.origin)
          ) {
            throw new ForbiddenException(
              'Stored route access cannot be verified',
            );
          }
          const origin = shipment.origin;
          const authorized = mapCandidates.some(
            (pin) =>
              pin.type === shipment.kind &&
              pin.sourceId === shipment.sourceId &&
              pin.coordinates.every((value, index) => value === origin[index]),
          );
          if (!authorized)
            throw new ForbiddenException(
              'Stored route access cannot be verified',
            );
        }
      }
    }
    // Skipped candidate warnings omit identifiers when reading saved runs.

    return {
      ...run.parameters,
      mapCandidates,
      runId,
      warnings: Array.isArray(run.parameters.warnings)
        ? run.parameters.warnings.flatMap((warning) =>
            warning &&
            typeof warning === 'object' &&
            !Array.isArray(warning) &&
            typeof warning.code === 'string'
              ? [{ code: warning.code }]
              : [],
          )
        : [],
    };
  }
  async transferProposal(
    requestItemId: string,
    runId: string,
    actor: string,
    scope: PermissionScope,
  ) {
    await this.read(requestItemId, runId, actor, scope);
    const saved = await this.prisma.optimizationRun.findFirst({
      where: {
        id: runId,
        requestItemId,
        companyId: scope.companyId,
        status: 'COMPLETED',
        requestItem: { request: scope },
      },
      include: {
        optimizationOptions: {
          where: { isRecommended: true, optionType: 'TRANSFER' },
          include: { sourceLines: true },
        },
      },
    });
    const option = saved?.optimizationOptions[0];
    if (!saved?.matchResultId || !option || !option.remainingQuantity.isZero())
      throw new ConflictException(
        'A complete transfer recommendation is required',
      );
    const parameters = saved.parameters;
    const deadline =
      parameters && typeof parameters === 'object' && !Array.isArray(parameters)
        ? parameters.deadline
        : null;
    if (
      !deadline ||
      typeof deadline !== 'object' ||
      Array.isArray(deadline) ||
      typeof deadline.input !== 'string' ||
      typeof deadline.utc !== 'string'
    )
      throw new ConflictException('Stored deadline cannot be verified');
    const snapshot = await this.prepare(requestItemId, actor, scope, {
      currencyCode: saved.currencyCode,
      deadline: deadline.input,
    });
    if (
      snapshot.deadlineMs !== Date.parse(deadline.utc) ||
      (snapshot.requestLimit !== undefined &&
        (snapshot.requestLimit === null ||
          snapshot.deadlineMs > snapshot.requestLimit))
    )
      throw new ConflictException('Delivery deadline changed');
    const fresh = await this.evaluate(snapshot, new Map());
    const plan = fresh.result.recommended;
    if (
      !plan ||
      snapshot.match?.id !== saved.matchResultId ||
      !plan.cost.toDecimalPlaces(2).eq(option.totalCost) ||
      plan.allocations.length !== option.sourceLines.length ||
      !plan.allocations.every(
        ({ source, quantity }) =>
          source.kind === 'TRANSFER' &&
          option.sourceLines.some(
            (l) => l.inventoryStockId === source.id && l.quantity.eq(quantity),
          ),
      )
    )
      throw new ConflictException(
        'Recommendation changed. Run optimization again',
      );
    return {
      matchId: saved.matchResultId,
      lines: plan.allocations.map(({ source, quantity }) => ({
        stockId: source.id,
        quantity,
      })),
    };
  }

  async run(
    requestItemId: string,
    userId: string,
    scope: PermissionScope,
    input: { currencyCode: string; deadline?: string },
  ) {
    const snapshot = await this.prepare(requestItemId, userId, scope, input);
    const { response, plans, pins, byId, result, requiredQuantity } =
      await this.evaluate(snapshot, new Map());
    const { now, match } = snapshot;
    const run = await this.prisma.optimizationRun.create({
      data: {
        companyId: scope.companyId,
        requestItemId,
        matchResultId: match?.id,
        algorithmVersion: 'bounded-exact-v1',
        status: 'COMPLETED',
        objective: 'MINIMUM_COST',
        currencyCode: input.currencyCode,
        startedAt: now,
        completedAt: new Date(),
        parameters: { ...response, mapCandidates: pins },
        optimizationOptions: {
          create: plans.map(({ category, plan, shipments }, index) => ({
            optionType:
              category === 'PARTIAL'
                ? new Set(shipments.map((line) => line.kind)).size === 2
                  ? 'MIXED'
                  : shipments[0].kind
                : (category as 'TRANSFER' | 'PURCHASE' | 'MIXED'),
            rank: index + 1,
            totalCost: plan.cost.toDecimalPlaces(2),
            isRecommended: plan === result.recommended,
            coveredQuantity: plan.quantity,
            remainingQuantity: requiredQuantity.minus(plan.quantity),
            transportCost: shipments
              .reduce((total, line) => total.plus(line.costs.transport), zero)
              .toDecimalPlaces(2),
            purchaseCost: shipments
              .reduce((total, line) => total.plus(line.costs.purchase), zero)
              .toDecimalPlaces(2),
            sourceLines: {
              create: plan.allocations.map(({ source, quantity }) => ({
                sourceType:
                  source.kind === 'TRANSFER' ? 'INVENTORY' : 'SUPPLIER_OFFER',
                inventoryStockId:
                  source.kind === 'TRANSFER' ? source.id : undefined,
                supplierMaterialOfferId: byId.get(source.id)?.offerId,
                supplierCommitmentId:
                  source.kind === 'PURCHASE' ? source.id : undefined,
                quantity,
                estimatedUnitCost: source.unitCost.toDecimalPlaces(2),
              })),
            },
          })),
        },
      },
    });
    return { runId: run.id, ...response };
  }

  async simulate(
    requestItemId: string,
    userId: string,
    scope: PermissionScope,
    input: {
      currencyCode: string;
      deadline?: string;
      scenarios: { name: string; overrides: SimulationOverrides }[];
    },
  ) {
    if (
      new Set(input.scenarios.map((scenario) => scenario.name)).size !==
      input.scenarios.length
    )
      throw new BadRequestException('Scenario names must be unique');
    const snapshot = await this.prisma.$transaction(
      (db) => this.prepare(requestItemId, userId, scope, input, db, true),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    const routes = new Map<string, Route | null>();
    const baseline = (await this.evaluate(snapshot, routes)).response;
    const scenarios = [];
    for (const scenario of input.scenarios) {
      const result = (await this.evaluate(snapshot, routes, scenario.overrides))
        .response;
      scenarios.push({ name: scenario.name, result });
    }
    return { baseline, scenarios };
  }

  private async prepare(
    requestItemId: string,
    userId: string,
    scope: PermissionScope,
    input: { currencyCode: string; deadline?: string },
    db: Prisma.TransactionClient = this.prisma,
    simulation = false,
  ) {
    const now = new Date();
    const item = await db.materialRequestItem.findFirst({
      where: { id: requestItemId, request: scope },
      include: {
        materialDemands: linkedDemand,
        material: { include: matchingMaterial },
        request: {
          include: {
            site: { include: { fulfillmentLocation: true, project: true } },
          },
        },
      },
    });
    if (!item) throw new NotFoundException('Material request item not found');
    const { request } = item;
    if (
      request.site.projectId !== request.projectId ||
      request.site.project.companyId !== request.companyId
    ) {
      throw new ForbiddenException('Invalid destination scope');
    }
    if (item.unit !== item.material.baseUnit || item.requestedQuantity.lte(0)) {
      throw new BadRequestException(
        'The request must have a positive quantity in the material base unit',
      );
    }

    if (
      !item.material.category.isActive ||
      !compileRequirements(item.technicalRequirements, item.material).evaluate(
        item.material,
      ).compatible
    )
      throw new ConflictException(
        'Material no longer meets matching requirements',
      );
    if (
      request.site.status !== 'ACTIVE' ||
      request.site.project.status !== 'ACTIVE' ||
      !item.material.isActive
    )
      throw new ConflictException('Inactive destination or material');
    if (!['SUBMITTED', 'PARTIALLY_FULFILLED'].includes(request.status))
      throw new BadRequestException(
        'Material request must be submitted and open',
      );
    // Match Sally's commitment lifecycle, including material already dispatched.
    const previousReservations = await db.reservation.aggregate({
      where: {
        requestItemId,
        status: { in: ['ACTIVE', 'IN_TRANSIT', 'CONSUMED'] },
      },
      _sum: { quantity: true },
    });
    const requiredQuantity = Prisma.Decimal.max(
      zero,
      item.requestedQuantity
        .minus(previousReservations._sum.quantity ?? zero)
        .minus(purchasedCoverage(item)),
    );

    const destinationLocation = request.site.fulfillmentLocation;
    const destination = verifiedPoint(
      destinationLocation,
      scope.companyId,
      now,
    );
    const deadline =
      input.deadline ?? request.requiredByDate?.toISOString().slice(0, 10);
    const deadlineMs = deadline
      ? deadlineInstant(
          deadline,
          destination ? destinationLocation?.timeZone : null,
        )
      : null;
    const inputs: SourceInput[] = [];
    let rates: FulfillmentRate[] = [];
    const match =
      simulation || requiredQuantity.gt(0)
        ? await db.matchResult.findFirst({
            where: {
              requestItemId,
              OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
            },
            orderBy: [{ executedAt: 'desc' }, { id: 'desc' }],
            include: { matchCandidates: { orderBy: { rank: 'asc' } } },
          })
        : null;
    if (
      (simulation || requiredQuantity.gt(0)) &&
      destination &&
      destinationLocation &&
      (simulation || deadlineMs !== null)
    ) {
      rates = await db.fulfillmentRate.findMany({
        where: {
          companyId: scope.companyId,
          materialId: item.materialId,
          currencyCode: input.currencyCode,
          approvedAt: { lte: now },
          approvedById: { not: null },
          revokedAt: null,
          AND: [
            { OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: now } }] },
            {
              OR: [
                { destinationId: null },
                { destinationId: destinationLocation.id },
              ],
            },
          ],
        },
      });

      const eligible = new Map<string, Decimal>();
      for (const candidate of match?.matchCandidates ?? []) {
        const proof = candidate.explanation;
        if (
          !proof ||
          typeof proof !== 'object' ||
          Array.isArray(proof) ||
          proof.materialMatch !== 'EXACT' ||
          proof.mandatoryTechnicalPassed !== true ||
          proof.technicalRequirementsChecked !== true
        )
          continue;
        const previous = eligible.get(candidate.inventoryStockId);
        eligible.set(
          candidate.inventoryStockId,
          previous
            ? Prisma.Decimal.max(previous, candidate.eligibleQuantity)
            : candidate.eligibleQuantity,
        );
      }
      const stocks = await db.inventoryStock.findMany({
        where: {
          id: { in: [...eligible.keys()] },
          batch: planningBatch(scope.companyId, item.materialId, now),
          location: {
            companyId: scope.companyId,
            isActive: true,
            AND: [activePlanningLocation(scope.companyId)],
            OR: [{ siteId: null }, { siteId: { not: request.siteId } }],
          },
        },
        include: {
          batch: true,
          location: {
            include: {
              site: { include: { project: true } },
              warehouse: { include: { project: true } },
              fulfillmentLocation: true,
            },
          },
          projectAllocations: true,
          reservations: {
            where: {
              status: 'ACTIVE',
              projectAllocationId: null,
            },
          },
        },
        orderBy: { id: 'asc' },
      });
      for (const stock of stocks) {
        const { site, warehouse, fulfillmentLocation } = stock.location;
        if (
          (!site && !warehouse) ||
          (site && warehouse) ||
          (site &&
            (site.status !== 'ACTIVE' ||
              site.project.companyId !== scope.companyId)) ||
          (warehouse &&
            (!warehouse.isActive ||
              warehouse.companyId !== scope.companyId ||
              (warehouse.project &&
                warehouse.project.companyId !== scope.companyId)))
        )
          continue;
        if (
          !(await this.canUseSource(
            userId,
            {
              companyId: scope.companyId,
              projectId:
                site?.projectId ??
                (warehouse?.warehouseType === 'PROJECT'
                  ? warehouse.projectId
                  : undefined) ??
                undefined,
              siteId: site?.id,
            },
            'optimization.run',
            simulation ? db : undefined,
          ))
        )
          continue;
        const available = freeBalance(
          stock.usableQuantity,
          sum(stock.projectAllocations.map((row) => row.quantity)),
          sum(stock.reservations.map((row) => row.quantity)),
        );
        const maximum = Prisma.Decimal.min(
          available,
          eligible.get(stock.id) ?? zero,
        );
        inputs.push({
          id: stock.id,
          kind: 'TRANSFER',
          exclusionReason: maximum.lte(0)
            ? 'NO_TRANSFERABLE_QUANTITY'
            : undefined,
          maximum,
          minimum: zero,
          batch: stock.batchId,
          readyAt: now,
          sourceScope: {
            companyId: scope.companyId,
            projectId:
              site?.projectId ??
              (warehouse?.warehouseType === 'PROJECT'
                ? warehouse.projectId
                : undefined) ??
              undefined,
            siteId: site?.id,
          },
          expiresAt: stock.batch.expiresAt,
          origin:
            fulfillmentLocation &&
            (!fulfillmentLocation.siteId ||
              fulfillmentLocation.siteId === site?.id) &&
            (!fulfillmentLocation.warehouseId ||
              fulfillmentLocation.warehouseId === warehouse?.id) &&
            !fulfillmentLocation.supplierId
              ? fulfillmentLocation
              : null,
        });
      }

      if (
        await this.canUseSource(
          userId,
          { companyId: scope.companyId },
          'optimization.run',
          simulation ? db : undefined,
        )
      ) {
        const commitments = await db.supplierQuantityCommitment.findMany({
          where: {
            remainingQuantity: { gt: 0 },
            confirmedAt: { lte: now },
            expiresAt: { gt: now },
            revokedAt: null,
            quotation: {
              approvedAt: { lte: now },
              approvedById: { not: null },
              revokedAt: null,
              validFrom: { lte: now },
              validUntil: { gt: now },
              unit: item.unit,
              offer: {
                isActive: true,
                materialId: item.materialId,
                supplier: { companyId: scope.companyId, status: 'ACTIVE' },
              },
            },
          },
          include: {
            procurementLines: commitmentOrders,
            quotation: { include: { dispatchLocation: true, offer: true } },
          },
          orderBy: { id: 'asc' },
        });
        for (const commitment of commitments) {
          const quote = commitment.quotation;
          if (
            quote.dispatchLocation.supplierId !== quote.offer.supplierId ||
            quote.dispatchLocation.siteId ||
            quote.dispatchLocation.warehouseId ||
            quote.dispatchLocation.inventoryLocationId ||
            quote.unitPrice.lt(0) ||
            commitment.remainingQuantity.gt(commitment.confirmedQuantity)
          )
            continue;
          inputs.push({
            id: commitment.id,
            kind: 'PURCHASE',
            exclusionReason:
              item.technicalRequirements &&
              Object.keys(item.technicalRequirements).length
                ? 'QUOTATION_TECHNICAL_ELIGIBILITY_UNVERIFIED'
                : quote.currencyCode !== input.currencyCode
                  ? 'CURRENCY_INCOMPARABLE'
                  : undefined,
            maximum: uncommitted(commitment),
            minimum: Prisma.Decimal.max(
              quote.minimumQuantity,
              quote.offer.minimumOrderQuantity,
            ),
            origin: quote.dispatchLocation,
            readyAt: commitment.readyAt,
            quotation: {
              ...quote,
              dispatchOverrideUntil: new Date(
                Math.min(+quote.validUntil, +commitment.expiresAt),
              ),
            },
            batch: commitment.supplierBatchRef
              ? quote.offer.supplierId + ':' + commitment.supplierBatchRef
              : null,
          });
        }
      }
    }

    return {
      now,
      destination,
      deadline,
      deadlineMs,
      requestLimit: request.requiredByDate
        ? deadlineInstant(
            request.requiredByDate.toISOString().slice(0, 10),
            destinationLocation?.timeZone,
          )
        : undefined,
      timeZone: destinationLocation?.timeZone ?? null,
      requiredQuantity,
      match,
      rates,
      inputs,
      companyId: scope.companyId,
      currencyCode: input.currencyCode,
      singleBatchOnly: item.singleBatchOnly,
    };
  }

  private async evaluate(
    snapshot: Awaited<
      ReturnType<TransferPurchaseOptimizationService['prepare']>
    >,
    routes: Map<string, Route | null>,
    overrides: SimulationOverrides = {},
  ) {
    const { now, destination, rates, companyId, match } = snapshot;
    const requiredQuantity =
      overrides.requiredQuantity === undefined
        ? snapshot.requiredQuantity
        : new Prisma.Decimal(overrides.requiredQuantity);
    const deadline = overrides.deadline ?? snapshot.deadline;
    const deadlineMs =
      overrides.deadline === undefined
        ? snapshot.deadlineMs
        : deadlineInstant(
            overrides.deadline,
            destination ? snapshot.timeZone : null,
          );
    if (overrides.deadline !== undefined && deadlineMs === null)
      throw new BadRequestException('Scenario deadline cannot be verified');
    const warnings: { id?: string; code: string }[] = [];
    if (!destination) warnings.push({ code: 'DESTINATION_UNVERIFIED' });
    if (deadlineMs === null) warnings.push({ code: 'DEADLINE_UNVERIFIED' });
    if (!match && requiredQuantity.gt(0))
      warnings.push({ code: 'MATCHING_RESULT_UNAVAILABLE' });
    const candidates: Candidate[] = [];
    const pins: StoredMapCandidate[] = [];
    const changes = new Map<string, SourceOverride>();
    for (const change of overrides.sources ?? []) {
      if (changes.has(change.sourceId))
        throw new BadRequestException('Duplicate source override');
      const matches = snapshot.inputs.filter(
        (source) => source.id === change.sourceId,
      );
      const source = matches[0];
      if (
        matches.length !== 1 ||
        !source ||
        !verifiedPoint(source.origin, companyId, now)
      )
        throw new BadRequestException('Scenario source is unavailable');
      const {
        exclude,
        maxQuantity,
        unitPrice,
        readyAt,
        fixedChargePerTrip,
        chargePerKilometer,
      } = change;
      if (
        exclude === true &&
        [
          maxQuantity,
          unitPrice,
          readyAt,
          fixedChargePerTrip,
          chargePerKilometer,
        ].some((value) => value !== undefined)
      )
        throw new BadRequestException('Excluded sources cannot be modified');
      if (
        Object.values({
          exclude,
          maxQuantity,
          unitPrice,
          readyAt,
          fixedChargePerTrip,
          chargePerKilometer,
        }).every((value) => value === undefined)
      )
        throw new BadRequestException('Source override has no changes');
      if (
        maxQuantity !== undefined &&
        new Prisma.Decimal(maxQuantity).gt(
          Prisma.Decimal.max(zero, source.maximum),
        )
      )
        throw new BadRequestException(
          'Scenario quantity cannot increase source availability',
        );
      if (
        (unitPrice !== undefined || readyAt !== undefined) &&
        !source.quotation
      )
        throw new BadRequestException(
          'Price and readiness overrides require a purchase source',
        );
      if (
        source.quotation?.deliveryIncludesTransport &&
        (fixedChargePerTrip !== undefined || chargePerKilometer !== undefined)
      )
        throw new BadRequestException(
          'Quotation already includes transportation',
        );
      if (
        readyAt !== undefined &&
        (!source.quotation ||
          !Number.isFinite(+new Date(readyAt)) ||
          +new Date(readyAt) >= +source.quotation.dispatchOverrideUntil)
      )
        throw new BadRequestException(
          'Scenario readiness exceeds the quotation or commitment window',
        );
      changes.set(change.sourceId, change);
    }
    if (requiredQuantity.gt(0) && destination && deadlineMs !== null) {
      const add = async (data: SourceInput) => {
        const origin = verifiedPoint(data.origin, companyId, now);
        if (!origin || !data.origin) {
          warnings.push({ id: data.id, code: 'ORIGIN_UNVERIFIED' });
          return;
        }
        const pin: StoredMapCandidate = {
          sourceId: data.id,
          type: data.kind,
          coordinates: origin,
          status: 'ELIGIBLE',
          reasonCode: null,
          locationId: data.origin.id,
          projectId: data.sourceScope?.projectId ?? null,
          siteId: data.sourceScope?.siteId ?? null,
        };
        pins.push(pin);
        const change = changes.get(data.id);
        const exclude = (
          reasonCode: string,
          status: MapCandidate['status'] = 'UNVERIFIED',
        ) => {
          pin.status = status;
          pin.reasonCode = reasonCode;
        };
        if (change?.exclude) {
          exclude('SCENARIO_SOURCE_EXCLUDED', 'EXCLUDED');
          return;
        }
        if (data.exclusionReason) {
          exclude(
            data.exclusionReason,
            data.exclusionReason === 'NO_TRANSFERABLE_QUANTITY'
              ? 'EXCLUDED'
              : 'UNVERIFIED',
          );
          if (pin.status === 'UNVERIFIED')
            warnings.push({ id: data.id, code: data.exclusionReason });
          return;
        }
        const dispatchAt = new Date(
          Math.max(
            +now,
            +(change?.readyAt === undefined
              ? data.readyAt
              : new Date(change.readyAt)),
          ),
        );
        const valid = rates.filter(
          (rate) =>
            (!rate.originId || rate.originId === data.origin?.id) &&
            rate.effectiveFrom <= dispatchAt &&
            (!rate.effectiveUntil || rate.effectiveUntil > dispatchAt),
        );
        const specificity = (rate: (typeof valid)[number]) =>
          Number(!!rate.originId) + Number(!!rate.destinationId);
        valid.sort((a, b) => specificity(b) - specificity(a));
        const rate = valid[0];
        if (
          !rate ||
          (valid[1] && specificity(rate) === specificity(valid[1])) ||
          rate.capacityQuantity.lte(0) ||
          rate.handlingSeconds === null ||
          rate.handlingSeconds < 0
        ) {
          exclude('RATE_OR_HANDLING_TIME_UNVERIFIED');
          warnings.push({
            id: data.id,
            code: 'RATE_OR_HANDLING_TIME_UNVERIFIED',
          });
          return;
        }
        const quote = data.quotation;
        const fixed = quote?.deliveryIncludesTransport
          ? zero
          : rate.fixedChargePerTrip;
        const distanceRate = quote?.deliveryIncludesTransport
          ? zero
          : rate.chargePerKilometer;
        const handling =
          quote?.handlingFee != null ? zero : rate.handlingPerUnit;
        const delivery =
          quote?.deliveryFee != null ? zero : rate.deliveryChargePerTrip;
        if (
          [fixed, distanceRate, handling, delivery].some(
            (value) => value === null || value.lt(0),
          ) ||
          fixed === null ||
          distanceRate === null ||
          handling === null ||
          delivery === null ||
          (quote?.deliveryIncludesTransport && quote.deliveryFee === null)
        ) {
          exclude('CHARGE_UNKNOWN');
          warnings.push({ id: data.id, code: 'CHARGE_UNKNOWN' });
          return;
        }
        const routeKey = data.origin.id + ':' + rate.vehicleProfile;
        if (!routes.has(routeKey))
          routes.set(
            routeKey,
            await this.routing.getRoute(
              origin,
              destination,
              rate.vehicleProfile,
            ),
          );
        const route = routes.get(routeKey);
        if (!route) {
          exclude('ROUTING_UNAVAILABLE');
          warnings.push({ id: data.id, code: 'ROUTING_UNAVAILABLE' });
          return;
        }
        const arrivalMs =
          +dispatchAt +
          Math.ceil((route.durationSeconds + rate.handlingSeconds) * 1000);
        if (data.expiresAt && arrivalMs >= +data.expiresAt) {
          exclude('BATCH_EXPIRES_BEFORE_ARRIVAL', 'EXCLUDED');
          return;
        }
        if (arrivalMs > deadlineMs) exclude('MISSES_DEADLINE', 'EXCLUDED');
        const purchase =
          change?.unitPrice === undefined
            ? (quote?.unitPrice ?? zero)
            : new Prisma.Decimal(change.unitPrice);
        const effectiveFixed =
          change?.fixedChargePerTrip === undefined
            ? fixed
            : new Prisma.Decimal(change.fixedChargePerTrip);
        const effectiveRate =
          change?.chargePerKilometer === undefined
            ? distanceRate
            : new Prisma.Decimal(change.chargePerKilometer);
        const transport = effectiveFixed.plus(
          effectiveRate.times(route.distanceMeters).div(1000),
        );
        // Quote fees are per commitment. Model a quoted shipment as one trip up to its vehicle capacity.
        const maximum = Prisma.Decimal.min(
          change?.maxQuantity === undefined
            ? data.maximum
            : new Prisma.Decimal(change.maxQuantity),
          rate.capacityQuantity,
        );
        if (maximum.isZero() && change?.maxQuantity !== undefined) {
          exclude('NO_TRANSFERABLE_QUANTITY', 'EXCLUDED');
          return;
        }
        if (maximum.lt(data.minimum))
          exclude('BELOW_MINIMUM_QUANTITY', 'EXCLUDED');
        const fixedHandling = quote?.handlingFee ?? zero;
        const deliveryCharge = quote?.deliveryFee ?? delivery;
        candidates.push({
          ...data,
          origin,
          maximum,
          arrivalMs,
          route,
          rateId: rate.id,
          tripCapacity: rate.capacityQuantity,
          unitCost: purchase.plus(handling),
          tripCost: transport.plus(deliveryCharge).plus(fixedHandling),
          purchase,
          handling,
          delivery: deliveryCharge,
          transport,
          fixedHandling,
          offerId: quote?.offerId,
        });
      };

      for (const source of snapshot.inputs) await add(source);
    }

    const result = optimize(
      candidates,
      requiredQuantity,
      deadlineMs ?? -Infinity,
      snapshot.singleBatchOnly,
    );
    const byId = new Map(
      candidates.map((candidate) => [candidate.id, candidate]),
    );
    const shipment = (line: Plan['allocations'][number]) => {
      const candidate = byId.get(line.source.id)!;
      const purchase = candidate.purchase.times(line.quantity);
      const transport = candidate.transport.times(line.trips);
      const handling = candidate.handling
        .times(line.quantity)
        .plus(candidate.fixedHandling.times(line.trips));
      const delivery = candidate.delivery.times(line.trips);
      return {
        sourceId: candidate.id,
        kind: candidate.kind,
        quantity: line.quantity.toString(),
        trips: line.trips,
        origin: candidate.origin,
        route: candidate.route,
        arrival: new Date(candidate.arrivalMs).toISOString(),
        rateId: candidate.rateId,
        costs: {
          purchase: purchase.toString(),
          transport: transport.toString(),
          handling: handling.toString(),
          delivery: delivery.toString(),
        },
      };
    };
    const plans = Object.entries(result.plans)
      .map(([category, plan]) => ({
        category,
        plan,
        shipments: plan.allocations.map(shipment),
      }))
      .sort(
        (a, b) =>
          Number(b.plan === result.recommended) -
            Number(a.plan === result.recommended) ||
          a.plan.cost.comparedTo(b.plan.cost) ||
          a.category.localeCompare(b.category),
      );
    pins.sort(
      (a, b) =>
        a.type.localeCompare(b.type) || a.sourceId.localeCompare(b.sourceId),
    );
    const mapCandidates: MapCandidate[] = pins.map(
      ({ sourceId, type, coordinates, status, reasonCode }) => ({
        sourceId,
        type,
        coordinates,
        status,
        reasonCode,
      }),
    );
    const response = {
      mapCandidates,
      comparison: ['TRANSFER', 'PURCHASE', 'MIXED'].map((category) => ({
        category,
        status: requiredQuantity.isZero()
          ? 'NOT_REQUIRED'
          : plans.some((plan) => plan.category === category)
            ? 'FEASIBLE'
            : warnings.length || result.limited
              ? 'UNVERIFIED'
              : 'INFEASIBLE',
      })),
      outcome: requiredQuantity.isZero()
        ? 'NO_FULFILLMENT_REQUIRED'
        : result.recommended
          ? 'FEASIBLE'
          : warnings.length || result.limited
            ? 'UNVERIFIED'
            : result.plans.PARTIAL
              ? 'PARTIAL'
              : 'INFEASIBLE',
      solverStatus: requiredQuantity.isZero()
        ? 'NOT_RUN'
        : result.limited
          ? 'LIMIT'
          : 'EXHAUSTED',
      currencyCode: snapshot.currencyCode,
      destination,
      requiredQuantity: requiredQuantity.toString(),
      deadline: {
        input: deadline ?? null,
        timeZone: snapshot.timeZone,
        utc: deadlineMs === null ? null : new Date(deadlineMs).toISOString(),
      },
      recommendedCategory:
        plans.find((entry) => entry.plan === result.recommended)?.category ??
        null,
      recommendationReason: result.recommended
        ? result.limited
          ? 'LOWEST_VERIFIED_COST_FOUND'
          : 'LOWEST_COST_AMONG_VERIFIED_CANDIDATES'
        : null,
      warnings,
      plans: plans.map(({ category, plan, shipments }) => ({
        category,
        totalCost: plan.cost.toString(),
        completionAt: new Date(plan.arrivalMs).toISOString(),
        transferQuantity: plan.allocations
          .filter((line) => line.source.kind === 'TRANSFER')
          .reduce((sum, line) => sum.plus(line.quantity), zero)
          .toString(),
        purchaseQuantity: plan.allocations
          .filter((line) => line.source.kind === 'PURCHASE')
          .reduce((sum, line) => sum.plus(line.quantity), zero)
          .toString(),
        quantity: plan.quantity.toString(),
        remaining: requiredQuantity.minus(plan.quantity).toString(),
        shipments,
      })),
    };
    return { response, plans, pins, byId, result, requiredQuantity };
  }
}
