import { Prisma } from '../generated/prisma/client.js';

type Decimal = Prisma.Decimal;
const zero = new Prisma.Decimal(0);
const step = new Prisma.Decimal('0.001');

export type Source = {
  id: string;
  kind: 'TRANSFER' | 'PURCHASE';
  maximum: Decimal;
  minimum: Decimal;
  tripCapacity: Decimal;
  unitCost: Decimal;
  tripCost: Decimal;
  arrivalMs: number;
  batch: string | null;
};
export type Allocation = { source: Source; quantity: Decimal; trips: number };
export type Plan = {
  allocations: Allocation[];
  quantity: Decimal;
  cost: Decimal;
  arrivalMs: number;
};
type Category = 'TRANSFER' | 'PURCHASE' | 'MIXED' | 'PARTIAL';
type Interval = {
  source: Source;
  lower: Decimal;
  upper: Decimal;
  trips: number;
};

function compareId(a: Source, b: Source) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function comparePlans(a: Plan, b: Plan) {
  const trips = (plan: Plan) =>
    plan.allocations.reduce((count, line) => count + line.trips, 0);
  return (
    a.cost.comparedTo(b.cost) ||
    a.arrivalMs - b.arrivalMs ||
    trips(a) - trips(b)
  );
}

export function optimize(
  sources: readonly Source[],
  required: Decimal,
  deadlineMs: number,
  singleBatch: boolean,
  nodeLimit = 100_000,
) {
  const eligible = sources
    .filter(
      (source) => source.arrivalMs <= deadlineMs && source.tripCapacity.gt(0),
    )
    .sort((a, b) => a.unitCost.comparedTo(b.unitCost) || compareId(a, b));
  const plans: Partial<Record<Category, Plan>> = {};
  const selected: Interval[] = [];
  let visited = 0;
  let limited = false;

  function record(
    lower: Decimal,
    upper: Decimal,
    fixed: Decimal,
    arrivalMs: number,
  ) {
    if (!selected.length) return;
    const quantity = Prisma.Decimal.min(required, upper);
    let remaining = quantity.minus(lower);
    let cost = fixed;
    // Within fixed trip intervals, allocate remaining units in marginal-cost order.
    const allocations = selected.map((interval) => {
      const extra = Prisma.Decimal.min(
        remaining,
        interval.upper.minus(interval.lower),
      );
      const assigned = interval.lower.plus(extra);
      remaining = remaining.minus(extra);
      cost = cost.plus(interval.source.unitCost.times(assigned));
      return {
        source: interval.source,
        quantity: assigned,
        trips: interval.trips,
      };
    });
    const kinds = new Set(selected.map((interval) => interval.source.kind));
    const category: Category = quantity.lt(required)
      ? 'PARTIAL'
      : kinds.size === 2
        ? 'MIXED'
        : selected[0].source.kind;
    const plan = { allocations, quantity, cost, arrivalMs };
    const previous = plans[category];
    if (
      !previous ||
      quantity.gt(previous.quantity) ||
      (quantity.equals(previous.quantity) && comparePlans(plan, previous) < 0)
    )
      plans[category] = plan;
  }

  function visit(
    index: number,
    lower: Decimal,
    upper: Decimal,
    fixed: Decimal,
    arrivalMs: number,
  ) {
    if (++visited > nodeLimit) {
      limited = true;
      return;
    }
    if (index === eligible.length || lower.equals(required)) {
      record(lower, upper, fixed, arrivalMs);
      return;
    }
    const source = eligible[index];
    const ceiling = Prisma.Decimal.min(source.maximum, required.minus(lower));
    const compatible =
      !singleBatch ||
      (source.batch !== null &&
        (!selected.length || selected[0].source.batch === source.batch));
    if (compatible && ceiling.gte(Prisma.Decimal.max(step, source.minimum))) {
      const firstTrip = Prisma.Decimal.max(step, source.minimum)
        .div(source.tripCapacity)
        .ceil()
        .toNumber();
      const lastTrip = ceiling.div(source.tripCapacity).ceil().toNumber();
      for (let trips = firstTrip; trips <= lastTrip && !limited; trips++) {
        const tripLower = Prisma.Decimal.max(
          source.minimum,
          source.tripCapacity.times(trips - 1).plus(step),
        );
        const tripUpper = Prisma.Decimal.min(
          ceiling,
          source.tripCapacity.times(trips),
        );
        selected.push({ source, lower: tripLower, upper: tripUpper, trips });
        visit(
          index + 1,
          lower.plus(tripLower),
          upper.plus(tripUpper),
          fixed.plus(source.tripCost.times(trips)),
          Math.max(arrivalMs, source.arrivalMs),
        );
        selected.pop();
      }
    }
    if (!limited) visit(index + 1, lower, upper, fixed, arrivalMs);
  }

  if (eligible.length > 200) limited = true;
  else visit(0, zero, zero, zero, -Infinity);
  const full = [plans.TRANSFER, plans.PURCHASE, plans.MIXED].filter(
    (plan): plan is Plan => plan !== undefined,
  );
  full.sort(comparePlans);
  return { recommended: full[0] ?? null, plans, limited };
}
