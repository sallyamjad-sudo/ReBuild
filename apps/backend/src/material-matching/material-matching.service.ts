import {
  BadRequestException, ConflictException, Injectable, NotFoundException,
} from '@nestjs/common';
import { AuthorizationService } from '../auth/authorization.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { stockLocationFilters } from '../inventory-locations/inventory-location-scope.js';
import { databaseCode } from '../projects/project-policy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  authorizeDestination, discoverAlternatives, eligibleExactStock, fingerprint, loadMatchingContext,
  loadMatchingItem, type MatchingContext,
} from './matching-eligibility.js';
import {
  algorithmVersion, daysToExpiry, distanceKm, rankAndAllocate, resultTtlMs, scoreCandidate,
  scoringVersion, scoringWeights, type LocationPriority, type MatchingMode,
} from './matching-scoring.js';
import { cosine, SemanticMatchingProvider } from './semantic-matching.provider.js';
import { substitutionRules } from './substitution-policy.js';
import { semanticText } from './technical-requirements.js';

const candidateDetails = {
  include: {
    inventoryStock: {
      select: {
        id: true,
        batchId: true, locationId: true, usableQuantity: true, damagedQuantity: true, quarantinedQuantity: true, updatedAt: true,
        batch: { include: { material: true } },
        location: { include: {
          site: { include: { project: { select: { id: true, name: true } } } },
          warehouse: { include: { project: { select: { id: true, name: true } } } },
        } },
      },
    },
  },
  orderBy: { rank: 'asc' },
} satisfies Prisma.MatchResult$matchCandidatesArgs;

type ExactStock = Awaited<ReturnType<typeof eligibleExactStock>>;
type Alternatives = Awaited<ReturnType<typeof discoverAlternatives>>;
type Snapshot = { context: MatchingContext; stocks: ExactStock; alternatives: Alternatives; now: Date };
type Inference = { similarities?: Map<string, number>; signature?: string; reason?: string; elapsedMs: number };

function validateId(id: string) {
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    throw new BadRequestException('Invalid UUID');
  }
}

function inputs(snapshot: Snapshot) {
  const requested = semanticText(snapshot.context.item.material);
  const description = snapshot.context.technical.requirements?.description;
  return [description ? description + '\n' + requested : requested,
    requested, ...snapshot.alternatives.map(({ material }) => semanticText(material))];
}

@Injectable()
export class MaterialMatchingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthorizationService,
    private readonly semantic: SemanticMatchingProvider,
  ) {}

  private async transaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.prisma.$transaction(work, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      } catch (error: unknown) {
        if (!databaseCode(error, 'P2034')) throw error;
        if (attempt === 2) throw new ConflictException('Concurrent inventory change. Run matching again.');
      }
    }
    throw new ConflictException('Matching could not be completed');
  }

  private async snapshot(tx: Prisma.TransactionClient, id: string, actor: string): Promise<Snapshot> {
    const context = await loadMatchingContext(tx, this.auth, actor, await loadMatchingItem(tx, id), 'run');
    const now = new Date();
    const [stocks, alternatives] = context.demand.gt(0)
      ? await Promise.all([eligibleExactStock(tx, context, now), discoverAlternatives(tx, context, now)])
      : [[], []];
    return { context, stocks, alternatives, now };
  }

  private async infer(id: string, actor: string): Promise<Inference> {
    const snapshot = await this.transaction(async (tx) => {
      const context = await loadMatchingContext(tx, this.auth, actor, await loadMatchingItem(tx, id), 'run');
      const now = new Date();
      const alternatives = context.demand.gt(0) ? await discoverAlternatives(tx, context, now) : [];
      return { context, stocks: [], alternatives, now };
    });
    if (snapshot.context.demand.eq(0)) return { reason: 'Demand is already covered', elapsedMs: 0 };
    const start = performance.now();
    const texts = inputs(snapshot);
    try {
      const [query, ...vectors] = await this.semantic.embed(texts);
      const materialIds = [snapshot.context.item.materialId, ...snapshot.alternatives.map(({ material }) => material.id)];
      return {
        signature: fingerprint(texts),
        similarities: new Map(materialIds.map((materialId, index) => [materialId, cosine(query, vectors[index])])),
        elapsedMs: Math.round(performance.now() - start),
      };
    } catch (error: unknown) {
      return { reason: error instanceof Error ? error.message : 'Local AI inference failed',
        elapsedMs: Math.round(performance.now() - start) };
    }
  }

  private recommend(snapshot: Snapshot, requestedMode: MatchingMode, inference?: Inference, snapshotMs = 0) {
    const start = performance.now();
    const { context, stocks, alternatives, now } = snapshot;
    const { item, site, demand, alreadyCovered } = context;
    const similarities = inference?.signature === fingerprint(inputs(snapshot)) ? inference?.similarities : undefined;
    const actualMode = similarities ? 'AI_ASSISTED' : 'STANDARD';
    const fallbackReason = requestedMode === 'AI_ASSISTED' && !similarities
      ? inference?.reason ?? 'Material text changed during inference. Run matching again.' : null;
    const { candidates, remaining, selectedBatchId } = rankAndAllocate(stocks.map((entry) => {
      const { stock, technical, eligibleQuantity, free, ownAvailable } = entry;
      const { location, batch } = stock;
      let priority: LocationPriority = 'OTHER_LOCATION';
      if (location.siteId === site.id) priority = 'SAME_SITE';
      else if (location.warehouse?.projectId === item.request.projectId) priority = 'PROJECT_WAREHOUSE';
      else if (location.site?.projectId === item.request.projectId) priority = 'SAME_PROJECT_SITE';
      else if (location.warehouse?.warehouseType === 'CENTRAL') priority = 'CENTRAL_WAREHOUSE';
      const distance = distanceKm(site, location.site ?? location.warehouse);
      const similarity = similarities?.get(item.materialId) ?? null;
      const result = scoreCandidate({ mode: actualMode, preference: technical.preference, exact: true,
        eligible: eligibleQuantity, demand, location: priority, distance,
        daysToExpiry: daysToExpiry(batch.expiresAt, now), cosine: similarity });
      return {
        inventoryStockId: stock.id, batchId: stock.batchId, eligibleQuantity, stock,
        expiresAt: batch.expiresAt, matchScore: new Prisma.Decimal(result.score),
        explanation: {
          materialMatch: 'EXACT', locationMatch: priority, batchCode: batch.batchCode,
          availableWithoutAllocation: free.toString(), availableFromProjectAllocations: ownAvailable.toString(),
          technicalRequirementsChecked: true, mandatoryTechnicalPassed: technical.compatible,
          technicalChecks: technical.checks, softPreference: technical.preference,
          distanceKm: distance, distanceVerified: distance !== null, semanticCosine: similarity,
          scoreBreakdown: result.breakdown, technicalEvidence: entry.technicalEvidence, stockEvidence: entry.evidence,
        },
      };
    }), demand, item.singleBatchOnly);
    const coverage = demand.minus(remaining);
    const covered = demand.eq(0);
    const status = covered ? 'ALREADY_COVERED' as const : remaining.eq(0) ? 'FULL_MATCH' as const
      : coverage.gt(0) ? 'PARTIAL_MATCH' as const : 'NO_MATCH' as const;

    const rules = alternatives.length ? substitutionRules().filter((rule) =>
      rule.companyId === item.request.companyId && rule.requestedCode === item.material.code) : [];
    const advisoryAlternatives = alternatives.map(({ material, technical }) => {
      const rule = rules.find((entry) => entry.alternativeCode === material.code);
      const classification = !technical.compatible ? 'TECHNICALLY_INCOMPATIBLE'
        : rule ? 'PERMITTED_ALTERNATIVE' : 'AUTHORIZATION_REQUIRED';
      const reason = !technical.compatible ? 'Mandatory technical specifications did not pass.'
        : rule ? 'Advisory only. Current reservation and fulfillment contracts require the exact requested material.'
          : 'A company substitution policy must explicitly permit this material pair.';
      return { materialId: material.id, name: material.name, code: material.code,
        unit: material.baseUnit, classification, reason, policyReference: technical.compatible ? rule?.reference ?? null : null,
        mandatoryTechnicalPassed: technical.compatible, technicalChecks: technical.checks,
        softPreference: technical.preference, semanticCosine: similarities?.get(material.id) ?? null };
    }).sort((a, b) => Number(b.mandatoryTechnicalPassed) - Number(a.mandatoryTechnicalPassed) ||
      (b.semanticCosine ?? 0) - (a.semanticCosine ?? 0) ||
      b.softPreference - a.softPreference || a.code.localeCompare(b.code));
    const metadata = {
      requestedMode, actualMode, fallbackReason, scoringVersion, weights: scoringWeights[actualMode],
      model: requestedMode === 'AI_ASSISTED' ? this.semantic.status() : null,
      originalRequestedQuantity: item.requestedQuantity.toString(), alreadyCoveredQuantity: alreadyCovered.toString(),
      coveragePercentage: covered ? 100 : coverage.div(demand).mul(100).toDecimalPlaces(2).toNumber(),
      selectedBatchId, requestEvidence: context.requestEvidence, inferenceMs: inference?.elapsedMs ?? 0,
      executionMs: Math.round(performance.now() - start + snapshotMs + (inference?.elapsedMs ?? 0)),
    };
    return {
      id: null, requestItemId: item.id, algorithmVersion, status, requestedQuantity: demand,
      proposedCoveredQuantity: coverage, remainingQuantity: remaining, executedAt: now,
      expiresAt: covered ? null : new Date(now.getTime() + resultTtlMs), metadata,
      matchCandidates: candidates.map(({ stock, batchId, expiresAt: _expiresAt, ...row }) => ({
        ...row, inventoryStock: { id: stock.id, batch: stock.batch, location: stock.location,
          batchId, locationId: stock.locationId, usableQuantity: stock.usableQuantity, damagedQuantity: stock.damagedQuantity,
          quarantinedQuantity: stock.quarantinedQuantity, updatedAt: stock.updatedAt },
      })),
      advisoryAlternatives,
    };
  }

  async runMatching(requestItemId: string, actor: string, mode: MatchingMode = 'STANDARD') {
    validateId(requestItemId);
    if (mode !== 'STANDARD' && mode !== 'AI_ASSISTED') throw new BadRequestException('Invalid matching mode');
    const inference = mode === 'AI_ASSISTED' ? await this.infer(requestItemId, actor) : undefined;
    return this.transaction(async (tx) => {
      const start = performance.now();
      const snapshot = await this.snapshot(tx, requestItemId, actor);
      const recommendation = this.recommend(snapshot, mode, inference, performance.now() - start);
      const { status, matchCandidates, advisoryAlternatives, id: _id, ...result } = recommendation;
      if (status === 'ALREADY_COVERED') return recommendation;
      const stored = await tx.matchResult.create({
        data: {
          ...result, status,
          matchCandidates: { create: matchCandidates.map(({ inventoryStock: _inventoryStock, ...row }) => row) },
        },
        include: { matchCandidates: candidateDetails, matchConfirmation: true },
      });
      return { ...stored, advisoryAlternatives };
    });
  }

  async compare(requestItemId: string, actor: string) {
    validateId(requestItemId);
    const inference = await this.infer(requestItemId, actor);
    return this.transaction(async (tx) => {
      const start = performance.now();
      const snapshot = await this.snapshot(tx, requestItemId, actor);
      const duration = performance.now() - start;
      return { standard: this.recommend(snapshot, 'STANDARD', undefined, duration),
        aiAssisted: this.recommend(snapshot, 'AI_ASSISTED', inference, duration) };
    });
  }

  async aiStatus(requestItemId: string, actor: string) {
    validateId(requestItemId);
    const item = await loadMatchingItem(this.prisma, requestItemId);
    await authorizeDestination(this.prisma, this.auth, actor, item, 'run');
    return this.semantic.status();
  }

  async workspaceContext(actor: string) {
    const grants = await this.auth.grants(actor, [
      'material_requests.read', 'material_requests.create', 'material_requests.update', 'material_requests.submit',
      'material_matching.read', 'material_matching.run', 'material_matching.confirm',
    ]);
    const destinations = await this.prisma.site.findMany({
      where: { OR: grants.map((grant) => ({
        id: grant.siteId, project: { companyId: grant.companyId, id: grant.projectId },
      })) },
      select: {
        id: true, name: true, status: true,
        project: { select: { id: true, name: true, status: true, company: { select: { id: true, name: true } } } },
      },
      orderBy: [{ project: { name: 'asc' } }, { name: 'asc' }, { id: 'asc' }],
    });
    return destinations.map((site) => ({
      ...site, capabilities: [...new Set(grants.filter((grant) =>
        grant.companyId === site.project.company.id &&
        (!grant.projectId || grant.projectId === site.project.id) && (!grant.siteId || grant.siteId === site.id),
      ).map((grant) => grant.code))],
    }));
  }

  async findAll(requestItemId: string, actor: string) {
    validateId(requestItemId);
    return this.transaction(async (tx) => {
      const item = await loadMatchingItem(tx, requestItemId);
      await authorizeDestination(tx, this.auth, actor, item, 'read');
      const stockAccess = await this.resultSourceAccess(tx, actor, item.request.companyId);
      return tx.matchResult.findMany({
        where: { requestItemId, matchCandidates: stockAccess },
        include: { matchCandidates: candidateDetails, matchConfirmation: true },
        orderBy: [{ executedAt: 'desc' }, { id: 'desc' }],
      });
    });
  }

  async findOne(id: string, actor: string) {
    validateId(id);
    return this.transaction(async (tx) => {
      const reference = await tx.matchResult.findUnique({ where: { id }, select: { requestItemId: true } });
      if (!reference) throw new NotFoundException('Matching result not found');
      const item = await loadMatchingItem(tx, reference.requestItemId);
      await authorizeDestination(tx, this.auth, actor, item, 'read');
      const stockAccess = await this.resultSourceAccess(tx, actor, item.request.companyId);
      const result = await tx.matchResult.findFirst({
        where: { id, matchCandidates: stockAccess },
        include: { requestItem: true, matchCandidates: candidateDetails, matchConfirmation: true },
      });
      if (!result) throw new NotFoundException('Matching result not found');
      return result;
    });
  }

  private async resultSourceAccess(tx: Prisma.TransactionClient, actor: string, companyId: string) {
    const scopes = stockLocationFilters(await this.auth.grants(actor, ['inventory_stock.read', 'reservation.create'], tx, companyId));
    return (scopes.length
      ? { every: { inventoryStock: { location: { companyId, OR: scopes } } } }
      : { none: {} }) satisfies Prisma.MatchCandidateListRelationFilter;
  }
}
