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
});
