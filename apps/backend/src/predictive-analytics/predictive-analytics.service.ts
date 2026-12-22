import { planningBatch, activePlanningLocation } from '../inventory/inventory-quantities.js';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuthorizationService } from '../auth/authorization.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  type AnalyticsMaterial,
  ExactDecimal,
  materialSelect,
} from '../project-analytics/analytics-metrics.js';
import {
  type ProjectEvidenceScope,
  projectInventoryLocation,
  projectStockEvidence,
  projectStockSelect,
} from '../project-analytics/project-stock-evidence.js';
import type {
  AnomalyQuery,
  ForecastQuery,
  HistoryQuery,
} from './predictive-analytics.controller.js';
import {
  dayMs,
  forecastRate, backtest,
  type HistoricalEvent,
  median,
  methodVersion,
  upperSeverity,
  weeklyAnomaly,
  weeklySeries,
} from './predictive-statistics.js';

const permission = 'predictive-analytics.read';
const quantity = (value: Prisma.Decimal) =>
  value.toDecimalPlaces(3, ExactDecimal.ROUND_HALF_UP).toFixed();
type History = { gte: Date; lt: Date };
type Series = ReturnType<typeof weeklySeries>;

@Injectable()
export class PredictiveAnalyticsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorization: AuthorizationService,
  ) {}

  async forecast(userId: string, projectId: string, input: ForecastQuery) {
    const window = this.window(input);
    const horizonDays = Number(input.horizonDays ?? 30);
    const scope = await this.authorize(userId, projectId);
    return this.prisma.$transaction(
      async (tx) => {
        const groups = await this.history(
          tx,
          scope,
          input.materialId,
          window.interval,
        );
        const stock = await tx.inventoryStock.findMany({
          where: {
            location: { ...projectInventoryLocation(scope), isActive: true, AND:[activePlanningLocation(scope.companyId)] },
            batch: planningBatch(scope.companyId, input.materialId),
          },
          select: projectStockSelect,
        });
        const coveredStock = new Map<
          string,
          { available: Prisma.Decimal; validRows: number; invalidRows: number }
        >();
        for (const row of stock) {
          const material = row.batch.material;
          const coverage = coveredStock.get(material.id) ?? {
            available: new ExactDecimal(0),
            validRows: 0,
            invalidRows: 0,
          };
          const [entry] = projectStockEvidence([row], projectId);
          if (entry) {
            coverage.available = coverage.available.plus(entry.available);
            coverage.validRows++;
          } else {
            coverage.invalidRows++;
          }
          coveredStock.set(material.id, coverage);
          if (!groups.has(material.id))
            groups.set(material.id, { material, requests: [], issues: [] });
        }
        const materials = [...groups.values()]
          .sort((a, b) => a.material.id.localeCompare(b.material.id))
          .map(({ material, requests, issues }) => {
            const requestHistory = weeklySeries(
              requests,
              material.baseUnit,
              window.interval.gte,
              window.weeks,
            );
            const issueHistory = weeklySeries(
              issues,
              material.baseUnit,
              window.interval.gte,
              window.weeks,
            );
            const demand = this.estimate(requestHistory, horizonDays);
            const consumption = this.estimate(issueHistory, horizonDays);
            const coverage = coveredStock.get(material.id);
            const available =
              coverage && !coverage.invalidRows
                ? coverage.available
                : undefined;
            const weeklyRate = forecastRate(issueHistory);
            const depletion =
              weeklyRate && available !== undefined
                ? {
                    status: 'ESTIMATED',
                    daysToDepletion: quantity(
                      new ExactDecimal(available).times(7).div(weeklyRate),
                    ),
                    horizonShortageQuantity: quantity(
                      ExactDecimal.max(
                        0,
                        weeklyRate.times(horizonDays).div(7).minus(available),
                      ),
                    ),
                    depletesWithinHorizon: weeklyRate
                      .times(horizonDays)
                      .gte(new ExactDecimal(available).times(7)),
                  }
                : {
                    status: 'INSUFFICIENT_DATA',
                    reason:
                      available === undefined
                        ? coverage?.invalidRows
                          ? 'INCONSISTENT_PROJECT_STOCK_EVIDENCE'
                          : 'NO_VALID_PROJECT_STOCK_EVIDENCE'
                        : 'NO_SUPPORTED_ISSUE_RATE',
                  };
            return {
              material,
              demand,
              consumption,
              currentAvailableQuantity: available?.toFixed() ?? null,
              stockEvidence: {
                validRows: coverage?.validRows ?? 0,
                invalidRows: coverage?.invalidRows ?? 0,
              },
              depletion,
            };
          });
        return {
          projectId,
          asOf: window.now,
          history: window.interval,
          horizonDays,
          horizonEnd: new Date(+window.now + horizonDays * dayMs),
          method: {
            name: 'MEDIAN_OF_COMPLETE_UTC_WEEK_BUCKETS',
            version: methodVersion,
          },
          status: materials.some(
            ({ demand, consumption }) =>
              demand.status === 'ESTIMATED' ||
              consumption.status === 'ESTIMATED',
          )
            ? 'ESTIMATED'
            : 'INSUFFICIENT_DATA',
          assumptions: [
            'Missing weeks are unknown. Forecasts require activity in every bucket and at least six valid events.',
            'Requested demand and stock issues are independent. Stock issues are a consumption proxy.',
            'Depletion assumes no replenishment or changes to stock restrictions and applies only to available project stock.',
          ],
          materials,
          procurementDelayRisk: {
            status: 'NOT_MEASURABLE',
            reason: 'NO_VERIFIED_COMPARABLE_DELIVERY_HISTORY',
          },
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async anomalies(userId: string, projectId: string, input: AnomalyQuery) {
    const window = this.window(input, input.to);
    const scope = await this.authorize(userId, projectId);
    let companyQuotesAllowed = true;
    try {
      await this.authorization.assertPermission(userId, permission, {
        companyId: scope.companyId,
      });
    } catch (error) {
      if (!(error instanceof ForbiddenException)) throw error;
      companyQuotesAllowed = false;
    }
    return this.prisma.$transaction(
      async (tx) => {
        const groups = await this.history(
          tx,
          scope,
          input.materialId,
          window.interval,
        );
        const eligibleQuoteMaterials = new Set<string>();
        let comparableSeries = 0;
        const detections = [];
        const bucketStart = new Date(+window.interval.lt - 7 * dayMs);
        for (const { material, requests, issues } of groups.values()) {
          for (const [type, events] of [
            ['REQUEST_VOLUME_SPIKE', requests],
            ['STOCK_ISSUE_VOLUME_SPIKE', issues],
          ] as const) {
            const series = weeklySeries(
              events,
              material.baseUnit,
              window.interval.gte,
              window.weeks,
            );
            if (series.eventCount) eligibleQuoteMaterials.add(material.id);
            const { comparable, detection } = weeklyAnomaly(series);
            if (comparable) comparableSeries++;
            if (!detection) continue;
            detections.push({
              type,
              projectId,
              materialId: material.id,
              unit: material.baseUnit,
              method: 'LATEST_BUCKET_TO_PRIOR_MEDIAN',
              version: methodVersion,
              thresholdMultiplier: detection.severity === 'HIGH' ? '3' : '2',
              observedAt: window.interval.lt,
              observationStart: bucketStart,
              explanation:
                'Latest seven-day total reached the documented multiple of the median prior seven-day total.',
              ...detection,
            });
          }
        }

        const quotes = !companyQuotesAllowed
          ? {
              status: 'COMPANY_PERMISSION_REQUIRED',
              comparableOffers: 0,
              detections: [],
            }
          : await this.quoteAnomalies(
              tx,
              scope,
              [...eligibleQuoteMaterials],
              window.now,
            );
        return {
          projectId,
          asOf: window.now,
          history: window.interval,
          historicalActivity: {
            status: comparableSeries ? 'EVALUATED' : 'INSUFFICIENT_DATA',
            comparableSeries,
          },
          currentQuotationPrices: {
            status: quotes.status,
            comparableOffers: quotes.comparableOffers,
          },
          anomalies: [...detections, ...quotes.detections].sort(
            (a, b) =>
              a.materialId.localeCompare(b.materialId) ||
              a.type.localeCompare(b.type) ||
              a.sourceRecordIds[0].localeCompare(b.sourceRecordIds[0]),
          ),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  private window(input: HistoryQuery, to?: string) {
    const now = new Date();
    const today = new Date(now.toISOString().slice(0, 10));
    const end = to ? new Date(to) : today;
    if (!Number.isFinite(+end) || end > today)
      throw new BadRequestException(
        'History end must be a valid UTC date no later than today',
      );
    const weeks = Number(input.historyWeeks ?? 8);
    return {
      now,
      weeks,
      interval: { gte: new Date(+end - weeks * 7 * dayMs), lt: end },
    };
  }

  private async authorize(userId: string, projectId: string) {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { companyId: true },
    });
    if (!project) throw new NotFoundException('Project not found');
    const scope = { ...project, projectId };
    await this.authorization.assertPermission(userId, permission, scope);
    return scope;
  }

  private async history(
    tx: Prisma.TransactionClient,
    scope: ProjectEvidenceScope,
    materialId: string | undefined,
    interval: History,
  ) {
    const requests = await tx.materialRequestItem.findMany({
      where: {
        materialId,
        request: {
          ...scope,
          site: { projectId: scope.projectId },
          createdAt: interval,
          status: { in: ['SUBMITTED', 'PARTIALLY_FULFILLED', 'FULFILLED'] },
        },
      },
      select: {
        id: true,
        material: { select: materialSelect },
        unit: true,
        requestedQuantity: true,
        request: { select: { createdAt: true } },
      },
    });
    const issues = await tx.stockMovement.findMany({
      where: {
        movementType: 'ISSUE',
        createdAt: interval,
        destinationLocationId: null,
        sourceLocation: projectInventoryLocation(scope),
        batch: { materialId },
      },
      select: {
        id: true,
        createdAt: true,
        quantity: true,
        batch: { select: { material: { select: materialSelect } } },
      },
    });
    const groups = new Map<
      string,
      {
        material: AnalyticsMaterial;
        requests: HistoricalEvent[];
        issues: HistoricalEvent[];
      }
    >();
    const groupFor = (material: AnalyticsMaterial) => {
      const group = groups.get(material.id) ?? {
        material,
        requests: [],
        issues: [],
      };
      groups.set(material.id, group);
      return group;
    };
    for (const row of requests)
      groupFor(row.material).requests.push({
        id: row.id,
        at: row.request.createdAt,
        unit: row.unit,
        quantity: row.requestedQuantity,
      });
    for (const row of issues) {
      const material = row.batch.material;
      groupFor(material).issues.push({
        id: row.id,
        at: row.createdAt,
        unit: material.baseUnit,
        quantity: row.quantity,
      });
    }
    return groups;
  }

  private estimate(series: Series, horizonDays: number) {
    const { eventCount, observedWeeks, totalWeeks, excludedEvents } = series;
    const evidence = { eventCount, observedWeeks, totalWeeks, excludedEvents, backtest:backtest(series) };
    const rate = forecastRate(series);
    return rate
      ? {
          status: 'ESTIMATED',
          medianWeeklyQuantity: quantity(rate),
          quantity: quantity(rate.times(horizonDays).div(7)),
          evidence,
        }
      : {
          status: 'INSUFFICIENT_DATA',
          reason: 'REQUIRES_ALL_WEEKS_AND_SIX_VALID_EVENTS',
          evidence,
        };
  }

  private async quoteAnomalies(
    tx: Prisma.TransactionClient,
    scope: ProjectEvidenceScope,
    materialIds: string[],
    now: Date,
  ) {
    const quotes = materialIds.length
      ? await tx.supplierQuotation.findMany({
          where: {
            approvedAt: { lte: now },
            approvedById: { not: null },
            revokedAt: null,
            validFrom: { lte: now },
            validUntil: { gt: now },
            offer: {
              isActive: true,
              materialId: { in: materialIds },
              supplier: { companyId: scope.companyId, status: 'ACTIVE' },
            },
            dispatchLocation: {
              companyId: scope.companyId,
              siteId: null,
              warehouseId: null,
              inventoryLocationId: null,
            },
          },
          orderBy: [{ approvedAt: 'desc' }, { id: 'asc' }],
          select: {
            id: true,
            approvedAt: true,
            unit: true,
            unitPrice: true,
            currencyCode: true,
            minimumQuantity: true,
            handlingFee: true,
            deliveryFee: true,
            deliveryIncludesTransport: true,
            offer: {
              select: {
                supplierId: true,
                minimumOrderQuantity: true,
                material: { select: materialSelect },
              },
            },
            dispatchLocation: { select: { supplierId: true } },
          },
        })
      : [];
    const groups = new Map<string, Map<string, (typeof quotes)[number]>>();
    for (const quote of quotes) {
      const { offer, handlingFee, deliveryFee } = quote;
      if (
        quote.dispatchLocation.supplierId !== offer.supplierId ||
        offer.material.baseUnit !== quote.unit ||
        !/^[A-Z]{3}$/.test(quote.currencyCode) ||
        handlingFee === null ||
        deliveryFee === null ||
        [
          quote.unitPrice,
          quote.minimumQuantity,
          offer.minimumOrderQuantity,
          handlingFee,
          deliveryFee,
        ].some((value) => !value.isFinite() || value.lt(0))
      )
        continue;
      const key = JSON.stringify([
        offer.material.id,
        quote.unit,
        quote.currencyCode,
        ExactDecimal.max(
          offer.minimumOrderQuantity,
          quote.minimumQuantity,
        ).toFixed(),
        handlingFee.toFixed(),
        deliveryFee.toFixed(),
        quote.deliveryIncludesTransport,
      ]);
      const group = groups.get(key) ?? new Map();
      if (!group.has(offer.supplierId)) group.set(offer.supplierId, quote);
      groups.set(key, group);
    }
    let comparableOffers = 0;
    const detections = [];
    for (const group of groups.values()) {
      const records = [...group.values()];
      if (records.length < 4) continue;
      for (const quote of records) {
        const peers = records.filter(({ id }) => id !== quote.id);
        const baseline = median(peers.map(({ unitPrice }) => unitPrice));
        if (baseline.lte(0)) continue;
        comparableOffers++;
        const severity = upperSeverity(quote.unitPrice, baseline);
        if (!severity) continue;
        detections.push({
          type: 'HIGH_QUOTED_UNIT_PRICE',
          projectId: scope.projectId,
          materialId: quote.offer.material.id,
          currencyCode: quote.currencyCode,
          unit: quote.unit,
          observed: quote.unitPrice.toFixed(),
          baseline: baseline.toFixed(),
          severity,
          method: 'UNIT_PRICE_TO_DISTINCT_SUPPLIER_MEDIAN',
          version: methodVersion,
          thresholdMultiplier: severity === 'HIGH' ? '3' : '2',
          sourceRecordIds: [quote.id],
          baselineEventCount: peers.length,
          observedEventCount: 1,
          observedAt: quote.approvedAt,
          explanation:
            'Current quoted unit price reached the documented multiple of the median of peer suppliers with matching recorded terms.',
        });
      }
    }
    return {
      status: comparableOffers ? 'EVALUATED' : 'INSUFFICIENT_DATA',
      comparableOffers,
      detections,
    };
  }
}
