import { Prisma } from '../generated/prisma/client.js';
import type { TransferPurchaseOptimizationService } from '../transfer-purchase-optimization/transfer-purchase-optimization.service.js';

type Result = Awaited<
  ReturnType<TransferPurchaseOptimizationService['simulate']>
>['baseline'];

const decimal = (value: string | number) => new Prisma.Decimal(value);
const delta = (before: string | number, after: string | number) =>
  decimal(after).minus(before).toString();

function selectedPlan(result: Result) {
  return result.plans.find(
    (plan) => plan.category === (result.recommendedCategory ?? 'PARTIAL'),
  );
}

function sourceChanges(
  before: ReturnType<typeof selectedPlan>,
  after: ReturnType<typeof selectedPlan>,
) {
  const key = (line: NonNullable<typeof before>['shipments'][number]) =>
    line.kind + ':' + line.sourceId;
  const previous = new Map(before?.shipments.map((line) => [key(line), line]));
  const next = new Map(after?.shipments.map((line) => [key(line), line]));
  return {
    added: [...next]
      .filter(([id]) => !previous.has(id))
      .map(([, line]) => ({ sourceId: line.sourceId, type: line.kind })),
    removed: [...previous]
      .filter(([id]) => !next.has(id))
      .map(([, line]) => ({ sourceId: line.sourceId, type: line.kind })),
    arrivalChanges: [...next].flatMap(([id, line]) => {
      const original = previous.get(id);
      return original && original.arrival !== line.arrival
        ? [
            {
              sourceId: line.sourceId,
              type: line.kind,
              baseline: original.arrival,
              scenario: line.arrival,
            },
          ]
        : [];
    }),
  };
}

export function compareRecommendations(baseline: Result, scenario: Result) {
  const before = selectedPlan(baseline);
  const after = selectedPlan(scenario);
  const explanations: string[] = [];
  const costReason =
    baseline.currencyCode !== scenario.currencyCode
      ? 'CURRENCY_CHANGED'
      : !decimal(baseline.requiredQuantity).eq(scenario.requiredQuantity)
        ? 'REQUIRED_QUANTITY_CHANGED'
        : baseline.solverStatus === 'LIMIT' || scenario.solverStatus === 'LIMIT'
          ? 'SEARCH_LIMIT'
          : baseline.outcome !== 'FEASIBLE' ||
              scenario.outcome !== 'FEASIBLE' ||
              !before ||
              !after
            ? 'FULL_PLANS_REQUIRED'
            : baseline.warnings.length || scenario.warnings.length
              ? 'UNVERIFIED_INPUTS'
              : null;
  const difference =
    costReason === null && before && after
      ? decimal(after.totalCost).minus(before.totalCost)
      : null;
  const baselineCost = before ? decimal(before.totalCost) : null;
  if (costReason) explanations.push(costReason);
  if (baseline.outcome !== scenario.outcome)
    explanations.push('FULFILLMENT_CHANGED');
  if (baseline.recommendedCategory !== scenario.recommendedCategory)
    explanations.push('RECOMMENDATION_CHANGED');
  if (difference?.lt(0)) explanations.push('DELIVERED_COST_DECREASED');
  if (difference?.gt(0)) explanations.push('DELIVERED_COST_INCREASED');
  const previousPins = new Map(
    baseline.mapCandidates.map((pin) => [pin.type + ':' + pin.sourceId, pin]),
  );
  const candidateChanges: {
    sourceId: string;
    type: 'TRANSFER' | 'PURCHASE';
    status: string;
    reasonCode: string | null;
  }[] = scenario.mapCandidates.flatMap((pin) => {
    const original = previousPins.get(pin.type + ':' + pin.sourceId);
    return original?.status !== pin.status ||
      original.reasonCode !== pin.reasonCode
      ? [
          {
            sourceId: pin.sourceId,
            type: pin.type,
            status: pin.status,
            reasonCode: pin.reasonCode,
          },
        ]
      : [];
  });
  const scenarioPinKeys = new Set(
    scenario.mapCandidates.map((pin) => pin.type + ':' + pin.sourceId),
  );
  for (const [key, pin] of previousPins) {
    if (!scenarioPinKeys.has(key))
      candidateChanges.push({
        sourceId: pin.sourceId,
        type: pin.type,
        status: 'NOT_EVALUATED',
        reasonCode: null,
      });
  }
  const deadlineMet = (result: Result) =>
    result.outcome === 'UNVERIFIED'
      ? null
      : result.outcome === 'FEASIBLE' ||
        result.outcome === 'NO_FULFILLMENT_REQUIRED';
  const sources = sourceChanges(before, after);
  if (sources.added.length || sources.removed.length)
    explanations.push('SELECTED_SOURCES_CHANGED');
  return {
    cost: {
      comparable: costReason === null,
      reason: costReason,
      absolute: difference?.toString() ?? null,
      percentage:
        difference && baselineCost?.gt(0)
          ? difference
              .div(baselineCost)
              .times(100)
              .toDecimalPlaces(2)
              .toString()
          : null,
    },
    quantityChanges: {
      transfer: delta(
        before?.transferQuantity ?? 0,
        after?.transferQuantity ?? 0,
      ),
      purchase: delta(
        before?.purchaseQuantity ?? 0,
        after?.purchaseQuantity ?? 0,
      ),
      unfilled: delta(
        before?.remaining ?? baseline.requiredQuantity,
        after?.remaining ?? scenario.requiredQuantity,
      ),
    },
    sources,
    candidateChanges,
    delivery: {
      baselineOutcome: baseline.outcome,
      baselineDeadlineMet: deadlineMet(baseline),
      scenarioDeadlineMet: deadlineMet(scenario),
      scenarioOutcome: scenario.outcome,
      baselineCompletionAt: before?.completionAt ?? null,
      scenarioCompletionAt: after?.completionAt ?? null,
      completionChangeSeconds:
        before && after
          ? (Date.parse(after.completionAt) - Date.parse(before.completionAt)) /
            1000
          : null,
    },
    explanations,
  };
}
