import { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OsrmRoutingProvider } from './routing.provider.js';

describe('OSRM provider', () => {
  afterEach(() => vi.unstubAllGlobals());
  const provider = () =>
    new OsrmRoutingProvider(
      new ConfigService({
        OPTIMIZATION_OSRM_URL: 'https://routing.example.test',
        OPTIMIZATION_OSRM_PROFILE: 'truck',
      }),
    );
  it('uses the provider road route and GeoJSON geometry', async () => {
    const geometry = {
      type: 'LineString',
      coordinates: [
        [1, 2],
        [3, 4],
      ],
    };
    const fetchRoute = vi.fn().mockResolvedValue(
      Response.json({
        code: 'Ok',
        routes: [{ distance: 80, duration: 30, geometry }],
      }),
    );
    vi.stubGlobal('fetch', fetchRoute);
    await expect(provider().getRoute([1, 2], [3, 4], 'truck')).resolves.toEqual(
      { distanceMeters: 80, durationSeconds: 30, geometry },
    );
    expect(String(fetchRoute.mock.calls[0][0])).toContain(
      '/route/v1/truck/1,2;3,4',
    );
  });
  it('returns unavailable on bad coordinates, missing profiles or network failure', async () => {
    const fetchRoute = vi.fn().mockRejectedValue(new Error('timed out'));
    vi.stubGlobal('fetch', fetchRoute);
    await expect(
      provider().getRoute([181, 2], [3, 4], 'truck'),
    ).resolves.toBeNull();
    await expect(
      provider().getRoute([1, 2], [3, 4], 'car'),
    ).resolves.toBeNull();
    expect(fetchRoute).not.toHaveBeenCalled();
    await expect(
      provider().getRoute([1, 2], [3, 4], 'truck'),
    ).resolves.toBeNull();
  });

  it.each([
    { code: 'NoRoute', routes: [] },
    {
      code: 'Ok',
      routes: [
        {
          distance: 80,
          duration: 30,
          geometry: {
            type: 'LineString',
            coordinates: [
              [1, 2],
              [3, 91],
            ],
          },
        },
      ],
    },
    {
      code: 'Ok',
      routes: [
        {
          distance: 80,
          duration: -1,
          geometry: {
            type: 'LineString',
            coordinates: [
              [1, 2],
              [3, 4],
            ],
          },
        },
      ],
    },
  ])('rejects unavailable or malformed route data', async (payload) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(payload)));
    await expect(
      provider().getRoute([1, 2], [3, 4], 'truck'),
    ).resolves.toBeNull();
  });

  it('rejects a plausible route when the local graph snapped an endpoint far outside its coverage', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      code: 'Ok',
      waypoints: [{ distance: 3 }, { distance: 16_043_851 }],
      routes: [{ distance: 2_100, duration: 230, geometry: { type: 'LineString', coordinates: [[46.6753, 24.7136], [46.668, 24.726]] } }],
    })));
    await expect(
      provider().getRoute([46.6753, 24.7136], [-118.2437, 34.0522], 'truck'),
    ).resolves.toBeNull();
  });

  it('aborts a stalled HTTP request at the configured timeout', async () => {
    const adapter = new OsrmRoutingProvider(
      new ConfigService({
        OPTIMIZATION_OSRM_URL: 'https://routing.example.test',
        OPTIMIZATION_OSRM_PROFILE: 'truck',
        OPTIMIZATION_OSRM_TIMEOUT_MS: '10',
      }),
    );
    const keepAlive = setInterval(() => {}, 100);
    const fetchRoute = vi.fn(
      (_url: URL, options: RequestInit) =>
        new Promise((_resolve, reject) => {
          options.signal!.addEventListener(
            'abort',
            () => reject(options.signal!.reason),
            { once: true },
          );
        }),
    );
    vi.stubGlobal('fetch', fetchRoute);
    try {
      await expect(
        adapter.getRoute([1, 2], [3, 4], 'truck'),
      ).resolves.toBeNull();
      expect(fetchRoute.mock.calls[0][1].signal?.aborted).toBe(true);
    } finally {
      clearInterval(keepAlive);
    }
  });

  it('sends route coordinates only to the explicitly configured loopback provider', async () => {
    const localProvider = new OsrmRoutingProvider(
      new ConfigService({
        OPTIMIZATION_OSRM_URL: 'http://127.0.0.1:15006',
        OPTIMIZATION_OSRM_PROFILE: 'truck',
      }),
    );
    const fetchRoute = vi.fn().mockResolvedValue(
      Response.json({
        code: 'Ok',
        routes: [{ distance: 2813.7, duration: 247.5, geometry: { type: 'LineString', coordinates: [[46.6753, 24.7136], [46.69, 24.725]] } }],
      }),
    );
    vi.stubGlobal('fetch', fetchRoute);
    const route = await localProvider.getRoute(
      [46.6753, 24.7136],
      [46.69, 24.725],
      'truck',
    );
    const target = new URL(fetchRoute.mock.calls[0][0]);
    expect(target.origin).toBe('http://127.0.0.1:15006');
    expect(target.pathname).toContain('/route/v1/truck/');
    expect(route?.distanceMeters).toBe(2813.7);
    expect(route?.durationSeconds).toBe(247.5);
    expect(route?.geometry.coordinates).toHaveLength(2);
    expect(fetchRoute).toHaveBeenCalledOnce();
  });
});

describe.runIf(process.env.RUN_LOCAL_OSRM_INTEGRATION === '1')(
  'local Riyadh OSRM integration',
  () => {
    it('returns a real local road route and rejects an unreachable destination', async () => {
      const localProvider = new OsrmRoutingProvider(
        new ConfigService({
          OPTIMIZATION_OSRM_URL: 'http://127.0.0.1:15006',
          OPTIMIZATION_OSRM_PROFILE: 'truck',
        }),
      );
      const route = await localProvider.getRoute(
        [46.6753, 24.7136],
        [46.69, 24.725],
        'truck',
      );
      expect(route).not.toBeNull();
      expect(route!.distanceMeters).toBeGreaterThan(1_000);
      expect(route!.durationSeconds).toBeGreaterThan(0);
      expect(route!.geometry.type).toBe('LineString');
      expect(route!.geometry.coordinates.length).toBeGreaterThan(2);
      expect(await localProvider.getRoute([46.6753, 24.7136], [-118.2437, 34.0522], 'truck')).toBeNull();
    });
  },
);
