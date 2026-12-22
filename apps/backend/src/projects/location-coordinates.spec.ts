import { describe, expect, it } from 'vitest';
import { locationCoordinates } from './location-coordinates.js';

describe('location coordinate pairs', () => {
  it('distinguishes omitted pairs from explicit clearing and preserves zero', () => {
    expect(locationCoordinates({})).toEqual({});
    expect(locationCoordinates({ latitude: null, longitude: null })).toEqual({
      latitude: null,
      longitude: null,
    });
    const pair = locationCoordinates({ latitude: 0, longitude: '-180.000000' });
    expect(pair.latitude?.toString()).toBe('0');
    expect(pair.longitude?.toString()).toBe('-180');
  });

  it.each([
    { latitude: 1 },
    { latitude: null, longitude: 1 },
    { latitude: 90.001, longitude: -180 },
    { latitude: 0, longitude: 180.000001 },
    { latitude: '0.0000001', longitude: 0 },
    { latitude: 0, longitude: Number.POSITIVE_INFINITY },
    { latitude: '1e1', longitude: 0 },
  ])('rejects incomplete, imprecise and out of range input %o', (value) => {
    expect(() => locationCoordinates(value)).toThrow();
  });
});
