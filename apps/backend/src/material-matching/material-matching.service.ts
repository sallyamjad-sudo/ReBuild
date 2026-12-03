import { AuthorizationService } from '../auth/authorization.service.js';
import { isExpired } from '../inventory/inventory-quantities.js';
import { stockLocationFilters } from '../inventory-locations/inventory-location-scope.js';
import { assertProjectOperation, databaseCode } from '../projects/project-policy.js';

import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

type Candidate = {
  inventoryStockId: string;
  eligibleQuantity: Prisma.Decimal;
  proposedQuantity: Prisma.Decimal;
  matchScore: number;
  sameSite: boolean;
  sourceType: string;
  batchCode: string;
  expiresAt: Date | null;
  explanation: Record<string, string | number | boolean | null>;
};

@Injectable()
export class MaterialMatchingService {
  private readonly algorithmVersion = '1.0.0';

  constructor(private readonly prisma: PrismaService, private readonly auth: AuthorizationService) {}

  private validateId(id: string): string {
  const uuidRegex =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;



  if (typeof id !== 'string' || !uuidRegex.test(id)) {
    throw new BadRequestException('Invalid UUID');
  }

  return id;
}


private positive(value: Prisma.Decimal): Prisma.Decimal {
  return value.gt(0) ? value : new Prisma.Decimal(0);
}

  private async transaction<T>(
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.prisma.$transaction(work, {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        });
      } catch (error: unknown) {
        if (
          databaseCode(error, 'P2034')
        ) {
          if (attempt < 2) continue;

          throw new ConflictException(
            'Concurrent inventory change. Please retry',
          );
        }

        throw error;
      }
    }

    throw new ConflictException('Matching could not be completed');
  }

  async runMatching(requestItemId: string, actor: string) {
    this.validateId(requestItemId);

    return this.transaction(async (tx) => {
      const item = await tx.materialRequestItem.findUnique({
        where: { id: requestItemId },
        include: {
          request: true,
          material: true,
        },
      });

      if (!item) {
        throw new NotFoundException('Material request item not found');
      }

      if (
        item.request.status !== 'SUBMITTED' &&
        item.request.status !== 'PARTIALLY_FULFILLED'
      ) {
        throw new ConflictException(
          'Material request must be submitted before matching',
        );
      }

      if (!item.material.isActive) {
        throw new BadRequestException('Requested material is inactive');
      }

      if (item.unit !== item.material.baseUnit) {
        throw new BadRequestException(
          'Request unit must match the material base unit',
        );
      }

      if (item.technicalRequirements !== null) {
        throw new BadRequestException(
          'Technical requirements need a dedicated validation rule before automatic matching',
        );
      }

      const project = await tx.project.findUnique({
        where: { id: item.request.projectId },
      });

      const site = await tx.site.findUnique({
        where: { id: item.request.siteId },
      });

      if (
        !project ||
        project.companyId !== item.request.companyId ||
        !site ||
        site.projectId !== project.id ||
        site.status !== 'ACTIVE'
      ) {
        throw new BadRequestException(
          'Request project or site is invalid or inactive',
        );
      }

      await this.auth.assertPermission(actor, 'material_matching.run', {
        companyId: project.companyId, projectId: project.id, siteId: site.id,
      }, tx);
      assertProjectOperation(project, 'initiate');
      const sourceScopes = stockLocationFilters(await this.auth.grants(actor, ['reservation.create'], tx, project.companyId));

      const previousReservations = await tx.reservation.aggregate({
        where: {
          requestItemId,
          status: { in: ['ACTIVE', 'CONSUMED'] },
        },
        _sum: { quantity: true },
      });

      const alreadyCovered =
        previousReservations._sum.quantity ??
        new Prisma.Decimal(0);

      const remainingDemand = this.positive(
        item.requestedQuantity.minus(alreadyCovered),
      );

      const stocks = sourceScopes.length ? await tx.inventoryStock.findMany({
        where: {
          batch: {
            materialId: item.materialId,
            isActive: true,
            material: { isActive: true, category: { isActive: true } },
            AND: [{ OR: [{ ownerCompanyId: null }, { ownerCompanyId: project.companyId }] }],
            OR: [{ supplierId: null }, { supplier: { companyId: project.companyId, status: 'ACTIVE' } }],
          },
          location: {
            AND: [{ OR: sourceScopes }],
            companyId: item.request.companyId,
            isActive: true,
            OR: [
              { warehouseId: null, site: { status: 'ACTIVE', project: { companyId: project.companyId, status: 'ACTIVE' } } },
              { siteId: null, warehouse: { companyId: project.companyId, isActive: true, warehouseType: 'CENTRAL', projectId: null } },
              { siteId: null, warehouse: { companyId: project.companyId, isActive: true, warehouseType: 'PROJECT',
                project: { companyId: project.companyId, status: 'ACTIVE' } } },
            ],
          },
          usableQuantity: { gt: 0 },
        },
        include: {
          batch: true,
          location: {
            include: {
              site: true,
              warehouse: true,
            },
          },
        },
      }) : [];

      const now = new Date();
      const candidates: Candidate[] = [];

      for (const stock of stocks) {
        if (isExpired(stock.batch.expiresAt, now)) {
          continue;
        }

        if (
          stock.location.site &&
          stock.location.site.status !== 'ACTIVE'
        ) {
          continue;
        }

        if (
          stock.location.warehouse &&
          !stock.location.warehouse.isActive
        ) {
          continue;
        }

        const allocations = await tx.projectAllocation.findMany({
          where: { inventoryStockId: stock.id, quantity: { gt: 0 } },
          include: {
            reservations: {
              where: { status: 'ACTIVE' },
            },
          },
        });

        let allocatedTotal = new Prisma.Decimal(0);
        let projectAllocationAvailable = new Prisma.Decimal(0);

        for (const allocation of allocations) {
          allocatedTotal = allocatedTotal.plus(
            allocation.quantity,
          );

          if (allocation.projectId === item.request.projectId) {
            const reserved = allocation.reservations.reduce(
              (sum, reservation) =>
                sum.plus(reservation.quantity),
              new Prisma.Decimal(0),
            );

            projectAllocationAvailable =
              projectAllocationAvailable.plus(
                this.positive(
                  allocation.quantity.minus(reserved),
                ),
              );
          }
        }

        const unallocatedReservations =
          await tx.reservation.aggregate({
            where: {
              inventoryStockId: stock.id,
              projectAllocationId: null,
              status: 'ACTIVE',
            },
            _sum: { quantity: true },
          });

        const unallocatedReserved =
          unallocatedReservations._sum.quantity ??
          new Prisma.Decimal(0);

        const freelyAvailable = this.positive(
          stock.usableQuantity
            .minus(allocatedTotal)
            .minus(unallocatedReserved),
        );

        const allActiveReservations =
          await tx.reservation.aggregate({
            where: {
              inventoryStockId: stock.id,
              status: 'ACTIVE',
            },
            _sum: { quantity: true },
          });

        const activelyReserved =
          allActiveReservations._sum.quantity ??
          new Prisma.Decimal(0);

        const eligibleQuantity = Prisma.Decimal.min(
          this.positive(
            stock.usableQuantity.minus(activelyReserved),
          ),
          freelyAvailable.plus(projectAllocationAvailable),
        );

        if (eligibleQuantity.lte(0)) {
          continue;
        }

        if (item.singleBatchOnly && stock.batchId !== stocks
          .filter((entry) => entry.batchId === stock.batchId)[0]?.batchId) {
          continue;
        }

        const sameSite =
          stock.location.siteId === item.request.siteId;

        const sameProjectWarehouse =
          stock.location.warehouse?.projectId ===
          item.request.projectId;

        // Explainable score (0-100):
        // 50: exact material + valid usable stock
        // 25: same site
        // 15: warehouse assigned to same project
        // 10: enough stock to cover remaining demand
        const score =
          50 +
          (sameSite ? 25 : 0) +
          (sameProjectWarehouse ? 15 : 0) +
          (eligibleQuantity.gte(remainingDemand) ? 10 : 0);

        candidates.push({
          inventoryStockId: stock.id,
          eligibleQuantity,
          proposedQuantity: new Prisma.Decimal(0),
          matchScore: score,
          sameSite,
          sourceType: sameSite
            ? 'SAME_SITE'
            : sameProjectWarehouse
              ? 'PROJECT_WAREHOUSE'
              : 'OTHER_COMPANY_LOCATION',
          batchCode: stock.batch.batchCode,
          expiresAt: stock.batch.expiresAt,
          explanation: {
            materialMatch: 'EXACT',
            locationMatch: sameSite
              ? 'SAME_SITE'
              : sameProjectWarehouse
                ? 'PROJECT_WAREHOUSE'
                : 'OTHER_LOCATION',
            batchCode: stock.batch.batchCode,
            eligibleQuantity: eligibleQuantity.toString(),
            availableWithoutAllocation:
              freelyAvailable.toString(),
            availableFromProjectAllocations:
              projectAllocationAvailable.toString(),
            expiresAt: stock.batch.expiresAt
              ? stock.batch.expiresAt.toISOString()
              : null,
            expiryVerified: stock.batch.expiresAt !== null,
            scoreMaterial: 50,
            scoreSameSite: sameSite ? 25 : 0,
            scoreProjectWarehouse: sameProjectWarehouse ? 15 : 0,
            scoreQuantity:
              eligibleQuantity.gte(remainingDemand) ? 10 : 0,
            technicalRequirementsChecked: false,
            distanceVerified: false,
          },
        });
      }

      // Rank candidates by score, available quantity, and expiry.
      candidates.sort((a, b) => {
        if (a.matchScore !== b.matchScore) {
          return b.matchScore - a.matchScore;
        }

        const quantityOrder =
          b.eligibleQuantity.comparedTo(a.eligibleQuantity);

        if (quantityOrder !== 0) {
          return quantityOrder;
        }

        const expiryA =
          a.expiresAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
        const expiryB =
          b.expiresAt?.getTime() ?? Number.MAX_SAFE_INTEGER;

        if (expiryA !== expiryB) {
          return expiryA - expiryB;
        }

        return a.inventoryStockId.localeCompare(
          b.inventoryStockId,
        );
      });

      const stockBatchMap = new Map(
        stocks.map((stock) => [stock.id, stock.batchId]),
      );

      let selectedBatchId: string | null = null;

      if (item.singleBatchOnly) {
        const batchGroups = new Map<
          string,
          {
            totalQuantity: Prisma.Decimal;
            bestScore: number;
          }
        >();

        for (const candidate of candidates) {
          const batchId = stockBatchMap.get(
            candidate.inventoryStockId,
          );

          if (!batchId) continue;

          const existing = batchGroups.get(batchId);

          if (existing) {
            existing.totalQuantity = existing.totalQuantity.plus(
              candidate.eligibleQuantity,
            );
            existing.bestScore = Math.max(
              existing.bestScore,
              candidate.matchScore,
            );
          } else {
            batchGroups.set(batchId, {
              totalQuantity: candidate.eligibleQuantity,
              bestScore: candidate.matchScore,
            });
          }
        }

        const rankedBatches = [...batchGroups.entries()].sort(
          ([idA, a], [idB, b]) => {
            const coverageA = Prisma.Decimal.min(
              a.totalQuantity,
              remainingDemand,
            );
            const coverageB = Prisma.Decimal.min(
              b.totalQuantity,
              remainingDemand,
            );

            const coverageOrder = coverageB.comparedTo(coverageA);

            if (coverageOrder !== 0) {
              return coverageOrder;
            }

            if (a.bestScore !== b.bestScore) {
              return b.bestScore - a.bestScore;
            }

            return idA.localeCompare(idB);
          },
        );

        selectedBatchId = rankedBatches[0]?.[0] ?? null;
      }

      let remaining = remainingDemand;

      for (const candidate of candidates) {
        if (remaining.lte(0)) break;

        if (item.singleBatchOnly) {
          const candidateBatchId = stockBatchMap.get(
            candidate.inventoryStockId,
          );

          if (candidateBatchId !== selectedBatchId) {
            continue;
          }
        }

        const proposedQuantity = Prisma.Decimal.min(
          remaining,
          candidate.eligibleQuantity,
        );

        if (proposedQuantity.gt(0)) {
          candidate.proposedQuantity = proposedQuantity;
          remaining = remaining.minus(proposedQuantity);
        }
      }

      const proposedCoveredQuantity =
        remainingDemand.minus(remaining);

      const status =
        remainingDemand.eq(0) || remaining.eq(0)
          ? 'FULL_MATCH'
          : proposedCoveredQuantity.gt(0)
            ? 'PARTIAL_MATCH'
            : 'NO_MATCH';

      return tx.matchResult.create({
        data: {
          requestItemId,
          algorithmVersion: this.algorithmVersion,
          status,
          requestedQuantity: remainingDemand,
          proposedCoveredQuantity,
          remainingQuantity: remaining,
          executedAt: new Date(),
          matchCandidates: {
            create: candidates.map((candidate, index) => ({
              inventoryStockId: candidate.inventoryStockId,
              eligibleQuantity: candidate.eligibleQuantity,
              proposedQuantity: candidate.proposedQuantity,
              matchScore: new Prisma.Decimal(candidate.matchScore),
              rank: index + 1,
              explanation: candidate.explanation,
            })),
          },
        },
        include: {
          matchCandidates: {
            include: {
              inventoryStock: {
                include: {
                  batch: { include: { material: true } },
                  location: {
                    include: {
                      site: true,
                      warehouse: true,
                    },
                  },
                },
              },
            },
            orderBy: { rank: 'asc' },
          },
        },
      });
    });
  }

  async findAll(requestItemId: string, actor: string) {
    this.validateId(requestItemId);

    const stockAccess = await this.resultSourceAccess(actor);
    return this.prisma.matchResult.findMany({
      where: { requestItemId, matchCandidates: stockAccess },
      include: {
        matchCandidates: {
          orderBy: { rank: 'asc' },
        },
      },
      orderBy: { executedAt: 'desc' },
    });
  }

  async findOne(id: string, actor: string) {
    this.validateId(id);

    const stockAccess = await this.resultSourceAccess(actor);
    const result = await this.prisma.matchResult.findFirst({
      where: { id, matchCandidates: stockAccess },
      include: {
        requestItem: true,
        matchCandidates: {
          include: {
            inventoryStock: {
              include: {
                batch: { include: { material: true } },
                location: {
                  include: {
                    site: true,
                    warehouse: true,
                  },
                },
              },
            },
          },
          orderBy: { rank: 'asc' },
        },
      },
    });

    if (!result) {
      throw new NotFoundException('Matching result not found');
    }

    return result;
  }

  private async resultSourceAccess(actor: string): Promise<Prisma.MatchCandidateListRelationFilter> {
    const scopes = stockLocationFilters(await this.auth.grants(actor, ['inventory_stock.read', 'reservation.create']));
    return scopes.length
      ? { every: { inventoryStock: { location: { OR: scopes } } } }
      : { none: {} };
  }
}
