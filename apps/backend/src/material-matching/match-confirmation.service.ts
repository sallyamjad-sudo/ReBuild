import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuthorizationService } from '../auth/authorization.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { sum } from '../inventory/inventory-quantities.js';
import { auditProject } from '../projects/project-audit.js';
import { databaseCode } from '../projects/project-policy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { authorizeDestination, eligibleExactStock, loadMatchingContext, matchingItemRelations } from './matching-eligibility.js';
import { algorithmVersion } from './matching-scoring.js';

function object(value: Prisma.JsonValue | null): Prisma.JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function stale(message: string): never {
  throw new ConflictException(`${message}. Run matching again.`);
}

@Injectable()
export class MatchConfirmationService {
  constructor(private readonly prisma: PrismaService, private readonly auth: AuthorizationService) {}

  async confirm(matchResultId: string, body: { confirmedById?: string }, expected?: {
    requestItemId: string; lines: { stockId: string; quantity: Prisma.Decimal }[];
  }) {
    const confirmedById = body?.confirmedById;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuid.test(matchResultId) || !confirmedById || !uuid.test(confirmedById)) {
      throw new BadRequestException('Result and confirming user must be valid UUIDs');
    }

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const [result, user] = await Promise.all([
            tx.matchResult.findUnique({
              where: { id: matchResultId },
              include: {
                requestItem: { include: matchingItemRelations },
                matchCandidates: { where: { proposedQuantity: { gt: 0 } }, orderBy: { rank: 'asc' } },
                matchConfirmation: true,
              },
            }),
            tx.user.findUnique({ where: { id: confirmedById } }),
          ]);
          if (!result) throw new NotFoundException('Matching result not found');
          if (!user) throw new NotFoundException('Confirming user not found');
          if (user.status !== 'ACTIVE') throw new BadRequestException('Confirming user is not active');
          const item = result.requestItem;
          if (expected) {
            if (item.id !== expected.requestItemId || result.algorithmVersion !== algorithmVersion ||
                expected.lines.length !== result.matchCandidates.length ||
                !result.matchCandidates.every(c => expected.lines.some(l =>
                  l.stockId === c.inventoryStockId && l.quantity.eq(c.proposedQuantity))))
              stale('Recommendation differs from the authorized matching proposal');
            const {companyId,projectId,siteId}=item.request;
            await this.auth.assertPermissions(confirmedById,['optimization.run','optimization.read'],
              {companyId,projectId,siteId},tx);
          }
          const site = await authorizeDestination(tx, this.auth, confirmedById, item, 'confirm');
          if (result.matchConfirmation) throw new ConflictException('Matching result is already confirmed');
          const now = new Date();
          if (result.expiresAt && result.expiresAt <= now) stale('Matching result has expired');

          let context;
          try {
            context = await loadMatchingContext(tx, this.auth, confirmedById, item, 'confirm', site);
          } catch (error: unknown) {
            if (error instanceof BadRequestException || error instanceof ConflictException) {
              stale(error.message);
            }
            throw error;
          }
          const metadata = object(result.metadata);
          const versioned = result.algorithmVersion === algorithmVersion;
          if (!context.demand.eq(result.requestedQuantity) ||
            (versioned && metadata.requestEvidence !== context.requestEvidence)) stale('Request or reservation commitments changed');
          if (result.proposedCoveredQuantity.lte(0) || !result.matchCandidates.length) {
            throw new ConflictException('Matching result has no quantities to confirm');
          }

          const proposed = sum(result.matchCandidates.map((row) => row.proposedQuantity));
          const stockIds = result.matchCandidates.map((row) => row.inventoryStockId);
          if (!proposed.eq(result.proposedCoveredQuantity) || proposed.gt(context.demand) ||
            new Set(stockIds).size !== stockIds.length) stale('Matching result has inconsistent proposals');
          const stocks = new Map((await eligibleExactStock(tx, context, now, stockIds)).map((row) => [row.stock.id, row]));
          const rows: { inventoryStockId: string; projectAllocationId: string | null; quantity: Prisma.Decimal }[] = [];
          const batches = new Set<string>();
          for (const candidate of result.matchCandidates) {
            const stock = stocks.get(candidate.inventoryStockId);
            const explanation = object(candidate.explanation);
            if (!stock || candidate.proposedQuantity.gt(stock.eligibleQuantity)) stale('A proposed stock is no longer eligible or available');
            if (versioned && (explanation.technicalEvidence !== stock.technicalEvidence ||
              explanation.stockEvidence !== stock.evidence)) stale('Proposed stock specifications or commitments changed');
            batches.add(stock.stock.batchId);
            const free = Prisma.Decimal.min(stock.free, candidate.proposedQuantity);
            if (free.gt(0)) rows.push({ inventoryStockId: stock.stock.id, projectAllocationId: null, quantity: free });
            let needed = candidate.proposedQuantity.minus(free);
            for (const allocation of stock.own) {
              if (needed.eq(0)) break;
              const take = Prisma.Decimal.min(needed, allocation.available);
              if (take.gt(0)) rows.push({ inventoryStockId: stock.stock.id, projectAllocationId: allocation.id, quantity: take });
              needed = needed.minus(take);
            }
            if (needed.gt(0)) stale('The proposal can no longer be distributed across allocations');
          }
          if (item.singleBatchOnly && batches.size > 1) stale('Request requires a single material batch');

          const confirmation = await tx.matchConfirmation.create({
            data: { matchResultId, confirmedById },
          });
          for (const row of rows) {
            await tx.reservation.create({
              data: { ...row, requestItemId: item.id, matchConfirmationId: confirmation.id,
                reservedById: confirmedById, status: 'ACTIVE', reservedAt: now },
            });
          }
          await auditProject(tx, {
            companyId: item.request.companyId, projectId: item.request.projectId,
            actorUserId: confirmedById, entityType: 'MatchConfirmation', entityId: confirmation.id,
            action: 'MATCH_CONFIRMED',
            after: { matchResultId, requestItemId: item.id, confirmedById, reservedQuantity: proposed.toString(), reservationCount: rows.length },
          });
          return tx.matchConfirmation.findUniqueOrThrow({
            where: { id: confirmation.id }, include: { reservations: true },
          });
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      } catch (error: unknown) {
        if (databaseCode(error, 'P2034')) {
          if (attempt < 2) continue;
          throw new ConflictException('Concurrent stock change. Run matching again.');
        }
        if (databaseCode(error, 'P2002')) throw new ConflictException('Matching result is already confirmed');
        throw error;
      }
    }
    throw new ConflictException('Could not confirm matching result');
  }
}
