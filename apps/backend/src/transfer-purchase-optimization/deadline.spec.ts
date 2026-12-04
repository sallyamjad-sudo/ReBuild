import { describe, expect, it } from 'vitest';
import { deadlineInstant } from './deadline.js';

describe('delivery deadline', () => {
  it.each([
    ['2026-03-08', '2026-03-09T03:59:59.999Z'],
    ['2026-11-01', '2026-11-02T04:59:59.999Z'],
  ])('resolves the end of %s across daylight saving', (input, expected) => {
    expect(
      new Date(deadlineInstant(input, 'America/New_York')!).toISOString(),
    ).toBe(expected);
  });
  it('preserves an explicitly offset instant', () => {
    expect(deadlineInstant('2026-12-03T10:30:00+03:00')).toBe(
      Date.parse('2026-12-03T07:30:00Z'),
    );
  });
  it('rejects date-only input without a valid time zone', () => {
    expect(deadlineInstant('2026-12-03')).toBeNull();
    expect(deadlineInstant('2026-12-03', 'invalid')).toBeNull();
  });

  it('rejects a local calendar day skipped by a timezone transition', () => {
    expect(deadlineInstant('2011-12-30', 'Pacific/Apia')).toBeNull();
  });
});
