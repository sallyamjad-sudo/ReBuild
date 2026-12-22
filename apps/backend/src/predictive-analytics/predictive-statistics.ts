import type { Prisma } from '../generated/prisma/client.js';
import { ExactDecimal } from '../project-analytics/analytics-metrics.js';

export const dayMs = 86_400_000;
const weekMs = 7 * dayMs;
export const methodVersion = '1';

export type HistoricalEvent = {
  id: string;
  at: Date;
  unit: string;
  quantity: Prisma.Decimal;
};

export function median(values: readonly Prisma.Decimal[]) {
  const sorted = [...values].sort((a, b) => a.comparedTo(b));
  const center = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? new ExactDecimal(sorted[center])
    : new ExactDecimal(sorted[center - 1]).plus(sorted[center]).div(2);
}

export function weeklySeries(
  events: readonly HistoricalEvent[],
  unit: string,
  start: Date,
  weeks: number,
) {
  const buckets = Array.from({ length: weeks }, () => ({
    total: new ExactDecimal(0),
    ids: [] as string[],
  }));
  const byId = new Map<string, HistoricalEvent[]>();
  for (const row of events) {
    const sameId = byId.get(row.id);
    if (sameId) sameId.push(row);
    else byId.set(row.id, [row]);
  }
  let excludedEvents = 0;
  let eventCount = 0;
  for (const records of byId.values()) {
    const row = records[0];
    const week = Math.floor((+row.at - +start) / weekMs);
    const identical = records.every(
      (other) =>
        +other.at === +row.at &&
        other.unit === row.unit &&
        other.quantity.eq(row.quantity),
    );
    if (
      !identical ||
      !Number.isFinite(week) ||
      week < 0 ||
      week >= weeks ||
      row.unit !== unit ||
      !row.quantity.isFinite() ||
      row.quantity.lte(0)
    ) {
      excludedEvents += records.length;
      continue;
    }
    excludedEvents += records.length - 1;
    buckets[week].total = buckets[week].total.plus(row.quantity);
    buckets[week].ids.push(row.id);
    eventCount++;
  }
  return {
    buckets,
    eventCount,
    excludedEvents,
    observedWeeks: buckets.filter(({ ids }) => ids.length).length,
    totalWeeks: weeks,
  };
}

export function forecastRate(series: ReturnType<typeof weeklySeries>) {
  if (series.observedWeeks !== series.totalWeeks || series.eventCount < 6)
    return null;
  return median(series.buckets.map(({ total }) => total));
}

// One-week holdout, using the same evidence gate with no future observations.
export function backtest(series: ReturnType<typeof weeklySeries>) {
  const train = series.buckets.slice(0,-1);
  const last = series.buckets.at(-1);
  if (!last?.ids.length || train.length < 4 || train.some(row=>!row.ids.length) ||
      train.reduce((n,row)=>n+row.ids.length,0) < 6) return {status:'INSUFFICIENT_DATA'};
  const predicted = median(train.map(row=>row.total));
  return {status:'EVALUATED',method:'LAST_WEEK_HOLDOUT', trainingWeeks:train.length,
    predicted:predicted.toFixed(), observed:last.total.toFixed(),
    absoluteError:predicted.minus(last.total).abs().toFixed()};
}

export function upperSeverity(
  observed: Prisma.Decimal,
  baseline: Prisma.Decimal,
) {
  if (baseline.lte(0)) return null;
  const scaled = new ExactDecimal(baseline);
  if (observed.gte(scaled.times(3))) return 'HIGH';
  if (observed.gte(scaled.times(2))) return 'MEDIUM';
  return null;
}

export function weeklyAnomaly(series: ReturnType<typeof weeklySeries>) {
  const earlier = series.buckets.slice(0, -1);
  const observation = series.buckets.at(-1)!;
  const peers = earlier.reduce((sum, { ids }) => sum + ids.length, 0);
  if (
    !observation.ids.length ||
    earlier.some(({ ids }) => !ids.length) ||
    peers < 5
  ) {
    return { comparable: false as const, detection: null };
  }
  const baseline = median(earlier.map(({ total }) => total));
  const severity = upperSeverity(observation.total, baseline);
  return {
    comparable: true as const,
    detection: severity
      ? {
          observed: observation.total.toFixed(),
          baseline: baseline.toFixed(),
          severity,
          sourceRecordIds: [...observation.ids].sort(),
          baselineEventCount: peers,
          observedEventCount: observation.ids.length,
        }
      : null,
  };
}
