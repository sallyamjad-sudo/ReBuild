import { ConflictException } from '@nestjs/common';
import type {
  TransferLogisticsEventType,
  TransferStatus,
} from '../generated/prisma/client.js';
import type { Route } from './logistics-planner.js';
import { pointAlong, routeProjection } from './route-progress.js';

export const openTransferStatuses = [
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'READY_TO_DISPATCH',
  'IN_TRANSIT',
  'ARRIVED',
  'PARTIALLY_RECEIVED',
] as const;

export const actions = [
  'READY',
  'DISPATCH',
  'START_DEMO',
  'STOP_DEMO',
  'DEMO_ARRIVE',
  'ARRIVE',
  'COMPLETE',
  'CANCEL',
] as const;
export type Action = (typeof actions)[number];

export const milestones = {
  READY: { status: 'READY_TO_DISPATCH', event: 'READY' },
  DISPATCH: { status: 'IN_TRANSIT', event: 'DISPATCHED' },
  ARRIVE: { status: 'ARRIVED', event: 'ARRIVED' },
  COMPLETE: { status: 'COMPLETED', event: 'COMPLETED' },
  CANCEL: { status: 'CANCELLED', event: 'CANCELLED' },
} as const;

export const demoDurationMs = 24_000;
type Simulation = { demoStartedAt: Date | null; demoElapsedMs: number | null };
type Reading = {
  type: TransferLogisticsEventType;
  latitude: number | null;
  longitude: number | null;
  occurredAt: Date;
  accuracyMeters?: number | null;
  observedAt?: Date | null;
};

export function demoElapsed(simulation: Simulation, now: Date) {
  const sinceStart = simulation.demoStartedAt
    ? now.getTime() - simulation.demoStartedAt.getTime()
    : 0;
  return Math.min(
    demoDurationMs,
    Math.max(0, (simulation.demoElapsedMs ?? 0) + sinceStart),
  );
}

export function tracking(
  simulation: Simulation,
  route: Route,
  latest: Reading | null,
  now: Date,
) {
  if (simulation.demoElapsedMs !== null && route.path.length >= 2) {
    const progress = demoElapsed(simulation, now) / demoDurationMs;
    return {
      mode: 'DEMO' as const,
      running: !!simulation.demoStartedAt && progress < 1,
      progress,
      position: pointAlong(route.path, progress),
      updatedAt: null,
      accuracyMeters: null,
      routeMatch: null,
    };
  }
  const position =
    latest?.latitude != null && latest.longitude != null
      ? { latitude: latest.latitude, longitude: latest.longitude }
      : null;
  const projection = position
    ? routeProjection(
        route,
        position,
        latest?.accuracyMeters ??
          (latest?.type === 'LIVE_LOCATION' ? Infinity : null),
      )
    : null;
  return {
    mode:
      latest?.type === 'LIVE_LOCATION'
        ? ('LIVE' as const)
        : latest
          ? ('MANUAL' as const)
          : ('NONE' as const),
    running: false,
    progress: projection?.progress ?? null,
    position,
    updatedAt: latest?.observedAt ?? latest?.occurredAt ?? null,
    accuracyMeters: latest?.accuracyMeters ?? null,
    routeMatch: projection?.state ?? null,
  };
}

export function trackingEstimate(
  current: ReturnType<typeof tracking>,
  route: Route,
  now: Date,
  dispatchedAt: Date | null,
  arrived: boolean,
  inTransit: boolean,
) {
  const updatedAt = current.updatedAt;
  const stale =
    inTransit &&
    current.mode !== 'DEMO' &&
    !!dispatchedAt &&
    +now - +(updatedAt ?? dispatchedAt) > 30_000;
  const duration =
    route.durationSeconds ??
    (route.travelMinutes === null ? null : route.travelMinutes * 60);
  const progress = arrived ? 1 : current.progress;
  const projectRoute = inTransit && !stale && progress !== null;
  const remainingDistanceKm = arrived
    ? 0
    : projectRoute && route.distanceKm !== null
      ? route.distanceKm * (1 - progress)
      : null;
  const remainingSeconds = arrived
    ? 0
    : projectRoute && current.mode === 'DEMO'
      ? Math.ceil((demoDurationMs / 1000) * (1 - progress))
      : projectRoute && duration !== null
        ? Math.ceil(duration * (1 - progress))
        : null;
  const estimateBasis =
    !projectRoute || remainingSeconds === null
      ? null
      : current.mode === 'DEMO'
        ? ('SIMULATION' as const)
        : current.mode === 'MANUAL'
          ? ('MANUAL_PROJECTION' as const)
          : route.provider === 'OSRM'
            ? ('ROAD_PROJECTION' as const)
            : ('STRAIGHT_LINE_PROJECTION' as const);
  const estimatedArrivalAt =
    !inTransit || remainingSeconds === null
      ? null
      : estimateBasis === 'SIMULATION'
        ? current.running
          ? new Date(+now + remainingSeconds * 1000)
          : null
        : updatedAt
          ? new Date(+updatedAt + remainingSeconds * 1000)
          : null;
  return {
    stale,
    remainingDistanceKm,
    remainingSeconds,
    estimatedArrivalAt,
    estimateBasis,
  };
}

export function allowedActions(
  status: TransferStatus,
  hasRoute: boolean,
  simulation: Simulation,
  now: Date,
): Action[] {
  switch (status) {
    case 'DRAFT':
      return ['READY', 'CANCEL'];
    case 'APPROVED':
      return ['READY', 'CANCEL'];
    case 'READY_TO_DISPATCH':
      return ['DISPATCH', 'CANCEL'];
    case 'IN_TRANSIT': {
      if (!hasRoute) return ['ARRIVE'];
      if (demoElapsed(simulation, now) >= demoDurationMs)
        return ['DEMO_ARRIVE', 'ARRIVE'];
      return [simulation.demoStartedAt ? 'STOP_DEMO' : 'START_DEMO', 'ARRIVE'];
    }
    case 'ARRIVED':
    case 'PARTIALLY_RECEIVED':
      return ['COMPLETE'];
    default:
      return [];
  }
}

export function assertAction(
  action: Action,
  status: TransferStatus,
  route: Route,
  simulation: Simulation,
  now: Date,
) {
  if (
    !allowedActions(status, route.path.length >= 2, simulation, now).includes(
      action,
    )
  )
    throw new ConflictException(
      'This action is unavailable at the current transfer stage',
    );
}
