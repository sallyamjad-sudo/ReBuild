import { describe, expect, it } from 'vitest';
import { quantity, zero } from '../inventory/inventory-quantities.js';
import {
  allowedOperations,
  assessmentCapacity,
  comparisonEligibilityIsCurrent,
  evaluateOptions,
  requireCapacity,
  technicalExclusion,
} from './damage-rules.js';
import { evidenceFilename, sanitizeEvidence } from './damage-evidence.js';

describe('Damage outcome rules', () => {
  const batch = {
    isActive: true,
    expiresAt: null,
    material: { isActive: true, category: { isActive: true } },
  };
  const assessment = {
    condition: 'RECOVERABLE' as const,
    permittedOperations: ['REPAIR', 'ALTERNATIVE_USE', 'RECYCLING'],
    reuseCleared: true,
    alternativeApplication: 'Nonstructural demonstration rack',
  };

  it('checks exact decimal capacity and rejects unrepresentable quantities', () => {
    expect(() =>
      requireCapacity(
        quantity('999999999999999.999'),
        quantity('999999999999999.998'),
      ),
    ).toThrow();
    expect(() => quantity('1.1251')).toThrow();
    expect(() => quantity('-1')).toThrow();
    expect(() => quantity('0')).toThrow();
  });

  it('shares capacity between outcomes and releases incomplete or cancelled quantities', () => {
    expect(
      assessmentCapacity({
        assessedQuantity: quantity('20'),
        materialRecoverys: [
          {
            status: 'COMPLETED',
            quantity: quantity('6'),
            verifiedQuantity: quantity('4.125'),
          },
          {
            status: 'PROCESSING',
            quantity: quantity('6'),
            verifiedQuantity: null,
          },
          {
            status: 'REJECTED',
            quantity: quantity('2'),
            verifiedQuantity: null,
          },
        ],
        wasteRecords: [
          { status: 'APPROVED', quantity: quantity('3') },
          { status: 'CANCELLED', quantity: quantity('4') },
        ],
      }).toString(),
    ).toBe('6.875');
  });

  it('excludes unsafe, expired and unapproved technical options', () => {
    expect(() => allowedOperations('UNUSABLE', ['RETURN_TO_STOCK'])).toThrow();
    expect(
      technicalExclusion(
        'REPAIR',
        { ...assessment, reuseCleared: false },
        batch,
      ),
    ).toMatch(/clearance/);
    expect(
      technicalExclusion(
        'REPAIR',
        { ...assessment, restrictions: 'Restricted reuse only' },
        batch,
      ),
    ).toMatch(/restricted/i);
    expect(
      technicalExclusion(
        'ALTERNATIVE_USE',
        { ...assessment, alternativeApplication: null },
        batch,
      ),
    ).toMatch(/application/);
    expect(
      technicalExclusion(
        'REPAIR',
        { ...assessment, alternativeApplication: null },
        {
          ...batch,
          expiresAt: new Date('1990-01-01'),
        },
      ),
    ).toMatch(/expired/);
    expect(technicalExclusion('RECYCLING', assessment, batch)).toBeNull();
  });

  it('allows authorized repair and reprocessing with a verification-only note', () => {
    const assessed = {
      ...assessment,
      permittedOperations: ['REPAIR', 'REPROCESS', 'RECYCLING', 'DISPOSAL'],
      alternativeApplication: null,
      restrictions:
        'Final technical verification required before return to stock.',
    };
    const exclusion = (option: Parameters<typeof technicalExclusion>[0]) =>
      technicalExclusion(option, assessed, batch);
    expect(exclusion('REPAIR')).toBeNull();
    expect(exclusion('REPROCESS')).toBeNull();
    const comparison = evaluateOptions(quantity('8'), {}, exclusion);
    expect(comparisonEligibilityIsCurrent(comparison, exclusion)).toBe(true);
    expect(
      comparisonEligibilityIsCurrent(
        evaluateOptions(quantity('8'), {}, (option) =>
          option === 'REPAIR' || option === 'REPROCESS'
            ? 'Earlier restriction check'
            : exclusion(option),
        ),
        exclusion,
      ),
    ).toBe(false);
  });

  it('blocks unrestricted stock for explicit applications, mixed instructions and unclear restrictions', () => {
    const note =
      'Final technical verification required before return to stock.';
    const assessed = {
      ...assessment,
      permittedOperations: [...assessment.permittedOperations, 'REPROCESS'],
    };
    for (const option of ['REPAIR', 'REPROCESS'] as const) {
      expect(
        technicalExclusion(option, { ...assessed, restrictions: note }, batch),
      ).toMatch(/restricted/i);
      for (const restrictions of [
        `${note} Non-structural use only.`,
        'Refer to assessor for application limits',
      ]) {
        expect(
          technicalExclusion(
            option,
            { ...assessed, alternativeApplication: null, restrictions },
            batch,
          ),
        ).toMatch(/restricted/i);
      }
    }
    expect(
      technicalExclusion(
        'ALTERNATIVE_USE',
        { ...assessed, restrictions: note },
        batch,
      ),
    ).toBeNull();
  });

  it('uses incremental net value, exposes missing inputs, and ranks ties deterministically', () => {
    const evaluate = (cost: string | undefined) =>
      evaluateOptions(
        quantity('8'),
        {
          REPAIR: { cost: '4.50', value: '10.50', quantity: '6.5' },
          RECYCLING: { cost, value: '7', quantity: '8' },
        },
        (option) =>
          ['REPAIR', 'RECYCLING'].includes(option) ? null : 'Ineligible',
      );
    const comparison = evaluate('1');
    expect(comparison.recommended).toEqual(['REPAIR', 'RECYCLING']);
    expect(
      comparison.options.find((row) => row.option === 'REPAIR'),
    ).toMatchObject({ net: '6.00', rank: 1, quantity: '6.5' });
    const missing = evaluate(undefined);
    expect(missing.comparisonComplete).toBe(false);
    expect(missing.recommended).toEqual([]);
    expect(
      missing.options.find((row) => row.option === 'RECYCLING'),
    ).toMatchObject({ net: null, rank: null, missing: ['incremental cost'] });
    expect(
      evaluateOptions(quantity('2'), { DISPOSAL: { cost: '3' } }, (option) =>
        option === 'DISPOSAL' ? null : 'Ineligible',
      ).options.at(-1),
    ).toMatchObject({ value: zero.toFixed(2), net: '-3.00' });
  });

  it('rejects malformed evidence and treats filenames as display data', () => {
    expect(() =>
      sanitizeEvidence(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    ).toThrow(/valid/);
    expect(() => sanitizeEvidence(Buffer.alloc(10), 9)).toThrow(/limit/);
    expect(evidenceFilename('../stage/\\photo.png')).not.toMatch(/[\\/]/);
  });
});
