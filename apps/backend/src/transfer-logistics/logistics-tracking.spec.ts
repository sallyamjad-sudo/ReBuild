import { afterEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '../generated/prisma/client.js';
import {
  TransferRouteProvider,
  TransferSourcePlanner,
} from './logistics-planner.js';
import {
  allowedActions,
  assertAction,
  demoDurationMs,
  tracking,
  trackingEstimate,
} from './logistics-tracking.js';
import {
  parseGps,
  pointAlong,
  routeProjection,
  withinArrival,
} from './route-progress.js';

const decimal = (value: string | number) => new Prisma.Decimal(value);
const coordinates = (latitude: number, longitude: number) => ({
  latitude: decimal(latitude),
  longitude: decimal(longitude),
});
const from = coordinates(32.085, 34.8);
const to = coordinates(32.067, 34.771);
const route = new TransferRouteProvider().estimate(from, to);
const start = new Date('2026-12-05T12:00:00Z');
const empty = { demoStartedAt: null, demoElapsedMs: null };
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('Logistics ranking and routes', () => {
  it('prefers a closer adequate source over excess stock', () => {
    const candidate = { route, cost: null, expiresAt: null };
    const ranked = new TransferSourcePlanner().rank(
      [
        {
          ...candidate,
          id: 'far',
          quantity: decimal('500'),
          route: { ...route, distanceKm: 9 },
        },
        {
          ...candidate,
          id: 'near',
          quantity: decimal('6.125'),
          route: { ...route, distanceKm: 1 },
        },
        {
          ...candidate,
          id: 'short',
          quantity: decimal('3'),
          route: { ...route, distanceKm: 0.1 },
        },
      ],
      decimal('6.1'),
    );
    expect(ranked.map((row) => row.id)).toEqual(['near', 'far', 'short']);
  });

  it('proposes only enough stock across multiple holds in route order', () => {
    const candidate = { route, cost: null, expiresAt: null };
    const results = new TransferSourcePlanner().recommend(
      [
        {
          ...candidate,
          id: 'b',
          quantity: decimal('8.130'),
          route: { ...route, distanceKm: 2 },
        },
        {
          ...candidate,
          id: 'a',
          quantity: decimal('3.125'),
          route: { ...route, distanceKm: 1 },
        },
        {
          ...candidate,
          id: 'c',
          quantity: decimal('8.125'),
          route: { ...route, distanceKm: null },
        },
      ],
      decimal('10.001'),
    );
    expect(results.map((row) => [row.id, row.quantity.toString()])).toEqual([
      ['a', '3.125'],
      ['b', '6.876'],
    ]);
  });

  it('uses OSRM road geometry and coalesces requests for the same coordinates', async () => {
    const fetcher = vi.fn(async (_url: URL) =>
      Response.json({
        code: 'Ok',
        routes: [
          {
            distance: 4120,
            duration: 430,
            geometry: {
              type: 'LineString',
              coordinates: [
                [34.8, 32.085],
                [34.79, 32.08],
                [34.771, 32.067],
              ],
            },
          },
        ],
      }),
    );
    vi.stubEnv('TRANSFER_OSRM_URL', 'https://routing.example.invalid');
    vi.stubGlobal('fetch', fetcher);
    const provider = new TransferRouteProvider();
    const [first, second] = await Promise.all([
      provider.resolve(from, to),
      provider.resolve(from, to),
    ]);
    expect(first).toMatchObject({
      provider: 'OSRM',
      distanceKm: 4.12,
      durationSeconds: 430,
    });
    expect(second).toEqual(first);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(String(fetcher.mock.calls[0][0])).toContain(
      '/route/v1/driving/34.800000,32.085000;34.771000,32.067000',
    );
  });

  it('falls back on timeout and malformed success and labels no route and missing endpoints unavailable', async () => {
    vi.stubEnv('TRANSFER_OSRM_URL', 'https://routing.example.invalid');
    const invalid = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          code: 'Ok',
          routes: [{ distance: 100, duration: 30, geometry: null }],
        }),
      )
      .mockRejectedValueOnce(new DOMException('Aborted', 'TimeoutError'))
      .mockResolvedValueOnce(Response.json({ code: 'NoRoute' }));
    vi.stubGlobal('fetch', invalid);
    expect((await new TransferRouteProvider().resolve(from, to)).provider).toBe(
      'STRAIGHT_LINE',
    );
    expect((await new TransferRouteProvider().resolve(from, to)).provider).toBe(
      'STRAIGHT_LINE',
    );
    expect((await new TransferRouteProvider().resolve(from, to)).provider).toBe(
      'UNAVAILABLE',
    );
    expect((await new TransferRouteProvider().resolve(null, to)).path).toEqual(
      [],
    );
  });

  it('coalesces recent reroutes, throttles moved fixes, and retries after the cooldown', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(start);
    vi.stubEnv(
      'TRANSFER_LIVE_OSRM_URL',
      'https://private-router.example.invalid',
    );
    const fetcher = vi.fn(async (_url: URL) =>
      Response.json({
        code: 'Ok',
        routes: [{ distance: 8400, duration: 625 }],
      }),
    );
    vi.stubGlobal('fetch', fetcher);
    const provider = new TransferRouteProvider();
    const origin = { latitude: 32, longitude: 34.7 };
    const moved = { latitude: 32.02, longitude: 34.72 };
    const destination = route.destination!;
    const results = await Promise.all([
      provider.remaining('shipment', origin, destination, start),
      provider.remaining('shipment', origin, destination, start),
    ]);
    expect(results).toEqual(
      Array(2).fill({
        distanceKm: 8.4,
        durationSeconds: 625,
        observedAt: start,
      }),
    );
    expect(String(fetcher.mock.calls[0][0])).toContain('overview=false');
    expect(
      await provider.remaining('shipment', moved, destination, start),
    ).toBeNull();
    expect(fetcher).toHaveBeenCalledOnce();
    const later = new Date(+start + 31_000);
    vi.setSystemTime(later);
    expect(
      await provider.remaining('shipment', moved, destination, start),
    ).toBeNull();
    expect(
      await provider.remaining('shipment', moved, destination, later),
    ).toMatchObject({ distanceKm: 8.4, observedAt: later });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('keeps GPS off the public planning router and leaves live estimates unknown on routing failure', async () => {
    vi.stubEnv('TRANSFER_OSRM_URL', 'https://router.project-osrm.org');
    vi.stubEnv('TRANSFER_LIVE_OSRM_URL', undefined);
    const fetcher = vi
      .fn()
      .mockRejectedValue(new DOMException('Timeout', 'TimeoutError'));
    vi.stubGlobal('fetch', fetcher);
    const provider = new TransferRouteProvider();
    const now = new Date();
    expect(
      await provider.remaining(
        'shipment',
        route.pickup!,
        route.destination!,
        now,
      ),
    ).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
    vi.stubEnv(
      'TRANSFER_LIVE_OSRM_URL',
      'https://private-router.example.invalid',
    );
    expect(
      await provider.remaining(
        'shipment',
        route.pickup!,
        route.destination!,
        now,
      ),
    ).toBeNull();
    expect(fetcher).toHaveBeenCalledOnce();
  });
});

describe('Tracking', () => {
  it('tracks demo distance along geometry with independent lifecycle state', () => {
    const active = { demoStartedAt: start, demoElapsedMs: 0 };
    const halfway = new Date(+start + demoDurationMs / 2);
    expect(tracking(active, route, null, halfway)).toMatchObject({
      mode: 'DEMO',
      running: true,
      progress: 0.5,
    });
    expect(
      tracking(active, route, null, halfway).position?.latitude,
    ).toBeCloseTo(32.076);
    expect(
      tracking(active, route, null, new Date(+start + 60_000)),
    ).toMatchObject({ progress: 1, running: false });
    expect(allowedActions('APPROVED', true, empty, start)).toEqual([
      'READY',
      'CANCEL',
    ]);
    expect(
      allowedActions('IN_TRANSIT', true, active, new Date(+start + 60_000)),
    ).toEqual(['DEMO_ARRIVE', 'ARRIVE']);
    expect(() =>
      assertAction('COMPLETE', 'IN_TRANSIT', route, empty, start),
    ).toThrow();
  });

  it('projects actual reports to the stored route and rejects an off-route projection', () => {
    const point = pointAlong(route.path, 0.25)!;
    expect(routeProjection(route, point, 14).progress).toBeCloseTo(0.25);
    expect(routeProjection(route, { latitude: 33, longitude: 34 }, 14)).toEqual(
      { state: 'OFF_ROUTE', progress: null },
    );
    expect(routeProjection(route, point, 90)).toEqual({
      state: 'LOW_ACCURACY',
      progress: null,
    });
    const fix = { ...point, occurredAt: start, accuracyMeters: 14 };
    expect(
      tracking(empty, route, { ...fix, type: 'LIVE_LOCATION' }, start).mode,
    ).toBe('LIVE');
    expect(
      tracking(empty, route, { ...fix, type: 'MANUAL_LOCATION' }, start).mode,
    ).toBe('MANUAL');
  });

  it('suppresses fabricated live ETA for stale, poor or off-route fixes', () => {
    const now = new Date(+start + 40_000);
    const point = pointAlong(route.path, 0.25)!;
    const base = {
      type: 'LIVE_LOCATION' as const,
      occurredAt: now,
      observedAt: now,
      accuracyMeters: 14,
      ...point,
    };
    for (const input of [
      { ...base, observedAt: start },
      { ...base, accuracyMeters: 110 },
      { ...base, latitude: 33 },
    ]) {
      const state = tracking(empty, route, input, now);
      expect(
        trackingEstimate(state, route, now, start, false, true),
      ).toMatchObject({
        estimatedArrivalAt: null,
        remainingDistanceKm: null,
        remainingSeconds: null,
      });
    }
    const state = tracking(empty, route, base, now);
    expect(
      trackingEstimate(state, route, now, start, false, true),
    ).toMatchObject({ estimateBasis: 'STRAIGHT_LINE_PROJECTION' });
  });

  it('validates coordinate, time and GPS uncertainty before geofencing', () => {
    const input = {
      latitude: 32.067,
      longitude: 34.771,
      accuracyMeters: 15,
      observedAt: start.toISOString(),
    };
    expect(withinArrival(parseGps(input, start), route.destination)).toBe(true);
    expect(
      withinArrival({ ...input, accuracyMeters: 75 }, route.destination),
    ).toBe(false);
    for (const invalid of [
      { ...input, latitude: 91 },
      { ...input, accuracyMeters: 0 },
      { ...input, observedAt: new Date(+start - 46_000).toISOString() },
    ])
      expect(() => parseGps(invalid, start)).toThrow();
  });
});
