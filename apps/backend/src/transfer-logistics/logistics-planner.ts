import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { distanceKm } from '../material-matching/matching-scoring.js';
import { distanceMeters } from './route-progress.js';

export type Position = { latitude: number; longitude: number };
type Coordinates = {
  latitude: Prisma.Decimal | null;
  longitude: Prisma.Decimal | null;
};
export type Route = {
  provider: 'OSRM' | 'STRAIGHT_LINE' | 'UNAVAILABLE';
  path: Position[];
  distanceKm: number | null;
  travelMinutes: number | null;
  durationSeconds?: number;
  pickup?: Position;
  destination?: Position;
};
export type RankedSource = {
  id: string;
  quantity: Prisma.Decimal;
  route: Route;
  cost: number | null;
  expiresAt: Date | null;
};

type LiveRoute = {
  distanceKm: number;
  durationSeconds: number;
  observedAt: Date;
};
const configuredRouter = () =>
  process.env.TRANSFER_OSRM_URL ??
  process.env.OPTIMIZATION_OSRM_URL ??
  'http://127.0.0.1:5000';
const configuredProfile = () =>
  process.env.TRANSFER_OSRM_PROFILE ??
  process.env.OPTIMIZATION_OSRM_PROFILE ??
  'driving';
const routePoints = (from: Position, to: Position) =>
  [from, to]
    .map(
      (point) => `${point.longitude.toFixed(6)},${point.latitude.toFixed(6)}`,
    )
    .join(';');

@Injectable()
export class TransferRouteProvider {
  private readonly cache = new Map<
    string,
    { until: number; route: Promise<Route> }
  >();
  private readonly liveCache = new Map<
    string,
    {
      origin: Position;
      destination: string;
      requestedAt: number;
      result: Promise<LiveRoute | null>;
    }
  >();

  estimate(from: Coordinates | null, to: Coordinates | null): Route {
    const distance = distanceKm(from, to);
    const format = (point: Coordinates | null) => {
      if (point?.latitude == null || point.longitude == null) return undefined;
      const position = {
        latitude: point.latitude.toNumber(),
        longitude: point.longitude.toNumber(),
      };
      return Number.isFinite(position.latitude) &&
        Number.isFinite(position.longitude) &&
        Math.abs(position.latitude) <= 90 &&
        Math.abs(position.longitude) <= 180
        ? position
        : undefined;
    };
    const pickup = format(from);
    const destination = format(to);
    if (distance === null || !pickup || !destination)
      return {
        provider: 'UNAVAILABLE',
        path: [],
        distanceKm: null,
        travelMinutes: null,
        ...(pickup ? { pickup } : {}),
        ...(destination ? { destination } : {}),
      };
    return {
      provider: 'STRAIGHT_LINE',
      path: [pickup, destination],
      pickup,
      destination,
      distanceKm: Math.round(distance * 100) / 100,
      travelMinutes: Math.max(1, Math.ceil((distance / 40) * 60)),
    };
  }

  async resolve(
    from: Coordinates | null,
    to: Coordinates | null,
  ): Promise<Route> {
    const fallback = this.estimate(from, to);
    if (!fallback.pickup || !fallback.destination) return fallback;
    const base = configuredRouter();
    const profile = configuredProfile();
    if (!base || !/^[a-z0-9_-]{1,30}$/i.test(profile)) return fallback;
    const points = routePoints(fallback.pickup, fallback.destination);
    const key = `${base}/${profile}/${points}`;
    const now = Date.now();
    const cached = this.cache.get(key);
    if (cached && cached.until > now) return cached.route;
    this.cache.delete(key);
    if (this.cache.size >= 512) {
      const oldest = this.cache.keys().next().value;
      if (oldest) this.cache.delete(oldest);
    }
    const route = this.query(base, profile, points, fallback);
    const entry = { until: now + 300_000, route };
    this.cache.set(key, entry);
    void route.then((value) => {
      if (value.provider !== 'OSRM') entry.until = Date.now() + 15_000;
    });
    return route;
  }

  async remaining(
    shipmentId: string,
    origin: Position,
    destination: Position,
    observedAt: Date,
  ) {
    const profile = configuredProfile();
    const base = this.liveRouter();
    const now = Date.now();
    if (
      !base ||
      !/^[a-z0-9_-]{1,30}$/i.test(profile) ||
      now - +observedAt > 30_000
    )
      return null;
    const key =
      base + '/' + profile + '/' + routePoints(destination, destination);
    const previous = this.liveCache.get(shipmentId);
    if (previous && now - previous.requestedAt < 30_000) {
      return previous.destination === key &&
        distanceMeters(previous.origin, origin) <= 125
        ? previous.result
        : null;
    }
    this.liveCache.delete(shipmentId);
    if (this.liveCache.size >= 512) {
      const oldest = this.liveCache.keys().next().value;
      if (oldest) this.liveCache.delete(oldest);
    }
    const fallback: Route = {
      provider: 'UNAVAILABLE',
      path: [],
      distanceKm: null,
      travelMinutes: null,
    };
    const result = this.query(
      base,
      profile,
      routePoints(origin, destination),
      fallback,
      false,
    ).then((route) =>
      route.provider === 'OSRM' &&
      route.distanceKm !== null &&
      route.durationSeconds !== undefined
        ? {
            distanceKm: route.distanceKm,
            durationSeconds: route.durationSeconds,
            observedAt,
          }
        : null,
    );
    this.liveCache.set(shipmentId, {
      origin,
      destination: key,
      requestedAt: now,
      result,
    });
    return result;
  }

  private liveRouter() {
    try {
      const explicitlyConfigured = process.env.TRANSFER_LIVE_OSRM_URL;
      const url = new URL(explicitlyConfigured ?? configuredRouter());
      if (url.hostname === 'router.project-osrm.org') return null;
      const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
      // Public planning providers must never inherit driver GPS routing.
      return local || (explicitlyConfigured && url.protocol === 'https:')
        ? url.href
        : null;
    } catch {
      return null;
    }
  }

  private async query(
    base: string,
    profile: string,
    points: string,
    fallback: Route,
    includeGeometry = true,
  ): Promise<Route> {
    try {
      const url = new URL(base);
      const timeout = Number(process.env.TRANSFER_OSRM_TIMEOUT_MS ?? 1200);
      if (
        !['https:', 'http:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        !Number.isInteger(timeout) ||
        timeout < 1 ||
        timeout > 5000
      )
        return fallback;
      url.pathname = `${url.pathname.replace(/\/$/, '')}/route/v1/${profile}/${points}`;
      url.search = includeGeometry
        ? 'overview=full&geometries=geojson&steps=false'
        : 'overview=false&steps=false';
      const response = await fetch(url, {
        signal: AbortSignal.timeout(timeout),
        redirect: 'error',
      });
      if (!response.ok && response.status !== 400) return fallback;
      const body = (await response.json()) as {
        code?: string;
        routes?: {
          distance?: number;
          duration?: number;
          geometry?: { type?: string; coordinates?: unknown[] };
        }[];
      };
      if (body.code === 'NoRoute' || body.code === 'NoSegment')
        return {
          ...fallback,
          provider: 'UNAVAILABLE',
          path: [],
          distanceKm: null,
          travelMinutes: null,
        };
      if (!response.ok) return fallback;
      const route = body.routes?.[0];
      const geometry = route?.geometry?.coordinates;
      if (
        body.code !== 'Ok' ||
        typeof route?.distance !== 'number' ||
        !Number.isFinite(route.distance) ||
        route.distance < 0 ||
        typeof route.duration !== 'number' ||
        !Number.isFinite(route.duration) ||
        route.duration < 0
      )
        return fallback;
      if (
        includeGeometry &&
        (route.geometry?.type !== 'LineString' ||
          !Array.isArray(geometry) ||
          geometry.length < 2 ||
          geometry.length > 20_000 ||
          !geometry.every(
            (p): p is [number, number] =>
              Array.isArray(p) &&
              p.length === 2 &&
              Number.isFinite(p[0]) &&
              Math.abs(p[0]) <= 180 &&
              Number.isFinite(p[1]) &&
              Math.abs(p[1]) <= 90,
          ))
      )
        return fallback;
      return {
        ...fallback,
        provider: 'OSRM',
        path: (includeGeometry ? (geometry as [number, number][]) : []).map(
          ([longitude, latitude]) => ({
            longitude,
            latitude,
          }),
        ),
        distanceKm: route.distance / 1000,
        travelMinutes: Math.ceil(route.duration / 60),
        durationSeconds: route.duration,
      };
    } catch {
      return fallback;
    }
  }
}

// Replace this adapter with approved optimizer recommendations. Callers own eligibility and permission checks.
@Injectable()
export class TransferSourcePlanner {
  rank<T extends RankedSource>(sources: T[], requested: Prisma.Decimal): T[] {
    const comparableCosts = sources.every((source) => source.cost !== null);
    return [...sources].sort((a, b) => {
      const coverage =
        Number(b.quantity.gte(requested)) - Number(a.quantity.gte(requested));
      const cost = comparableCosts ? (a.cost ?? 0) - (b.cost ?? 0) : 0;
      return (
        coverage ||
        cost ||
        (a.route.distanceKm ?? Infinity) - (b.route.distanceKm ?? Infinity) ||
        (a.route.travelMinutes ?? Infinity) -
          (b.route.travelMinutes ?? Infinity) ||
        (!a.quantity.gte(requested) && !b.quantity.gte(requested)
          ? b.quantity.comparedTo(a.quantity)
          : 0) ||
        (a.expiresAt?.getTime() ?? Infinity) -
          (b.expiresAt?.getTime() ?? Infinity) ||
        a.id.localeCompare(b.id)
      );
    });
  }

  recommend<T extends RankedSource>(sources: T[], requested: Prisma.Decimal) {
    let remaining = requested;
    return this.rank(sources, requested).flatMap((row) => {
      if (remaining.lte(0)) return [];
      const quantity = row.quantity.lt(remaining) ? row.quantity : remaining;
      remaining = remaining.minus(quantity);
      const coverage = row.quantity.gte(requested)
        ? 'Covers the request'
        : 'Combines reserved stock';
      const routing =
        row.route.distanceKm === null
          ? 'route distance unavailable'
          : 'selected in route order';
      return [{ id: row.id, quantity, reason: `${coverage} · ${routing}` }];
    });
  }
}
