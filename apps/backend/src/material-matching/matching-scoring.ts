import { Prisma } from '../generated/prisma/client.js';
import { sum, zero } from '../inventory/inventory-quantities.js';
import { normalizedSimilarity } from './semantic-matching.provider.js';

export type MatchingMode = 'STANDARD' | 'AI_ASSISTED';
export const algorithmVersion = '2.0.0';
export const resultTtlMs = 15 * 60_000;
export const scoringVersion = '1';
const dayMs = 86_400_000;

export const scoringWeights = {
  STANDARD: { technical: 40, exactMaterial: 20, quantity: 15, location: 10, distance: 10, expiry: 5, semantic: 0 },
  AI_ASSISTED: { technical: 35, exactMaterial: 15, quantity: 15, location: 10, distance: 10, expiry: 5, semantic: 10 },
} as const;

type Coordinates = { latitude: Prisma.Decimal | null; longitude: Prisma.Decimal | null };
export type LocationPriority = 'SAME_SITE' | 'PROJECT_WAREHOUSE' | 'SAME_PROJECT_SITE' | 'CENTRAL_WAREHOUSE' | 'OTHER_LOCATION';
const locationPriority: Record<LocationPriority, number> = {
  SAME_SITE: 1,
  PROJECT_WAREHOUSE: 0.8,
  SAME_PROJECT_SITE: 0.6,
  CENTRAL_WAREHOUSE: 0.4,
  OTHER_LOCATION: 0.2,
};

export function distanceKm(a: Coordinates | null, b: Coordinates | null) {
  if (!a || !b || a.latitude === null || a.longitude === null || b.latitude === null || b.longitude === null) return null;
  const latA = a.latitude.toNumber();
  const lonA = a.longitude.toNumber();
  const latB = b.latitude.toNumber();
  const lonB = b.longitude.toNumber();
  if (![latA, lonA, latB, lonB].every(Number.isFinite) ||
    Math.abs(latA) > 90 || Math.abs(latB) > 90 || Math.abs(lonA) > 180 || Math.abs(lonB) > 180) return null;
  const rad = Math.PI / 180;
  const haversine = Math.sin((latB - latA) * rad / 2) ** 2 +
    Math.cos(latA * rad) * Math.cos(latB * rad) * Math.sin((lonB - lonA) * rad / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, haversine))));
}

function round(value: number) {
  return Math.round(value * 100) / 100;
}

export function scoreCandidate(input: {
  mode: MatchingMode;
  preference: number;
  exact: boolean;
  eligible: Prisma.Decimal;
  demand: Prisma.Decimal;
  location: LocationPriority;
  distance: number | null;
  daysToExpiry: number | null;
  cosine: number | null;
}) {
  const w = scoringWeights[input.mode];
  const breakdown = {
    technical: round(w.technical * (0.5 + 0.5 * input.preference)),
    exactMaterial: input.exact ? w.exactMaterial : 0,
    quantity: input.demand.gt(0) ? round(Prisma.Decimal.min(input.eligible, input.demand).div(input.demand).mul(w.quantity).toNumber()) : 0,
    location: round(w.location * locationPriority[input.location]),
    distance: input.distance === null ? 0 : round(w.distance * Math.max(0, 1 - input.distance / 100)),
    expiry: input.daysToExpiry === null ? 0 : round(w.expiry * Math.max(0, 1 - input.daysToExpiry / 90)),
    semantic: w.semantic && input.cosine !== null ? round(w.semantic * normalizedSimilarity(input.cosine)) : 0,
  };
  return { breakdown, score: round(Object.values(breakdown).reduce((total, value) => total + value, 0)) };
}

export function daysToExpiry(expiresAt: Date | null, now: Date) {
  if (expiresAt === null) return null;
  const today = Date.parse(now.toISOString().slice(0, 10));
  return Math.max(0, (expiresAt.getTime() - today) / dayMs);
}

type RankedStock = {
  inventoryStockId: string;
  batchId: string;
  eligibleQuantity: Prisma.Decimal;
  matchScore: Prisma.Decimal;
  expiresAt: Date | null;
};

export function rankAndAllocate<T extends RankedStock>(
  stocks: T[], demand: Prisma.Decimal, singleBatchOnly: boolean,
) {
  const ranked = [...stocks].sort((a, b) => b.matchScore.comparedTo(a.matchScore) ||
    b.eligibleQuantity.comparedTo(a.eligibleQuantity) ||
    (a.expiresAt?.getTime() ?? Infinity) - (b.expiresAt?.getTime() ?? Infinity) ||
    a.inventoryStockId.localeCompare(b.inventoryStockId));
  const batchTotals = new Map<string, { coverage: Prisma.Decimal; firstRank: number }>();
  if (singleBatchOnly) {
    ranked.forEach((row, firstRank) => {
      const batch = batchTotals.get(row.batchId);
      batchTotals.set(row.batchId, {
        coverage: Prisma.Decimal.min(demand, sum([batch?.coverage ?? zero, row.eligibleQuantity])),
        firstRank: batch?.firstRank ?? firstRank,
      });
    });
  }
  const selectedBatchId = [...batchTotals].sort(([, a], [, b]) =>
    b.coverage.comparedTo(a.coverage) || a.firstRank - b.firstRank)[0]?.[0] ?? null;

  let remaining = demand;
  const candidates = ranked.map((row, index) => {
    const proposedQuantity = !singleBatchOnly || row.batchId === selectedBatchId
      ? Prisma.Decimal.min(remaining, row.eligibleQuantity) : zero;
    remaining = remaining.minus(proposedQuantity);
    return { ...row, proposedQuantity, rank: index + 1 };
  });
  return { candidates, selectedBatchId, remaining };
}
