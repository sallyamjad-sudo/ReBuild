import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export type Point = readonly [longitude: number, latitude: number];
export type Route = {
  distanceMeters: number;
  durationSeconds: number;
  geometry: { type: 'LineString'; coordinates: Point[] };
};

export function isPoint(value: unknown): value is Point {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === 'number' &&
    Number.isFinite(value[0]) &&
    Math.abs(value[0]) <= 180 &&
    typeof value[1] === 'number' &&
    Number.isFinite(value[1]) &&
    Math.abs(value[1]) <= 90
  );
}

export abstract class RoutingProvider {
  abstract getRoute(
    origin: Point,
    destination: Point,
    profile: string,
  ): Promise<Route | null>;
}

@Injectable()
export class OsrmRoutingProvider extends RoutingProvider {
  constructor(private readonly config: ConfigService) {
    super();
  }

  async getRoute(
    origin: Point,
    destination: Point,
    profile: string,
  ): Promise<Route | null> {
    const base = this.config.get<string>('OPTIMIZATION_OSRM_URL');
    if (
      !base ||
      !isPoint(origin) ||
      !isPoint(destination) ||
      profile !== this.config.get<string>('OPTIMIZATION_OSRM_PROFILE')
    )
      return null;

    try {
      const url = new URL(base);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
      url.pathname =
        url.pathname.replace(/\/$/, '') +
        '/route/v1/' +
        encodeURIComponent(profile) +
        '/' +
        origin.join(',') +
        ';' +
        destination.join(',');
      url.search = '?overview=full&geometries=geojson';
      const timeout = Number(
        this.config.get('OPTIMIZATION_OSRM_TIMEOUT_MS') ?? 3000,
      );
      if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 30000)
        return null;
      const response = await fetch(url, {
        signal: AbortSignal.timeout(timeout),
        redirect: 'error',
      });
      if (!response.ok) return null;
      const body = (await response.json()) as {
        code?: string;
        waypoints?: { distance?: number }[];
        routes?: {
          distance?: number;
          duration?: number;
          geometry?: Route['geometry'];
        }[];
      };
      // OSRM can snap coordinates outside a small extract to its nearest road
      // and return a plausible route. Reject distant snaps instead of treating
      // that route as coverage for a location the graph does not contain.
      if (
        body.waypoints &&
        (body.waypoints.length !== 2 ||
          body.waypoints.some(
            (waypoint) =>
              !Number.isFinite(waypoint.distance) || waypoint.distance! > 5_000,
          ))
      )
        return null;
      const route = body.routes?.[0];
      if (
        body.code !== 'Ok' ||
        typeof route?.distance !== 'number' ||
        !Number.isFinite(route.distance) ||
        route.distance < 0 ||
        typeof route.duration !== 'number' ||
        !Number.isFinite(route.duration) ||
        route.duration < 0 ||
        route.geometry?.type !== 'LineString' ||
        !Array.isArray(route.geometry.coordinates) ||
        route.geometry.coordinates.length < 2 ||
        !route.geometry.coordinates.every(isPoint)
      )
        return null;
      return {
        distanceMeters: route.distance,
        durationSeconds: route.duration,
        geometry: route.geometry,
      };
    } catch {
      return null;
    }
  }
}
