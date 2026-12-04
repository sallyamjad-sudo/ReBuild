import { describe, expect, it } from 'vitest';
import { Prisma } from '../generated/prisma/client.js';
import { distanceKm, scoreCandidate } from './matching-scoring.js';
import { cosine, normalizedSimilarity } from './semantic-matching.provider.js';
import { compileRequirements, parseRequirements, type MatchingMaterial } from './technical-requirements.js';

const attributes = [
  { id: 'diameter', code: 'diameter', dataType: 'NUMBER', unit: 'mm', enumOptions: [] },
  { id: 'coating', code: 'coating', dataType: 'ENUM', unit: null, enumOptions: ['bare', 'epoxy'] },
  { id: 'finish', code: 'finish', dataType: 'STRING', unit: null, enumOptions: [] },
  { id: 'ribbed', code: 'ribbed', dataType: 'BOOLEAN', unit: null, enumOptions: [] },
] as const;

function material(specs: Record<string, string | number | boolean> = {}): MatchingMaterial {
  return {
    id: 'rebar', categoryId: 'steel', code: 'RB16', name: 'Rebar', baseUnit: 'kg', description: null, isActive: true,
    materialAttributeValues: Object.entries(specs).map(([attributeId, value]) => ({ materialId: 'rebar', attributeId, value })),
    category: { id: 'steel', code: 'STEEL', name: 'Steel', description: null, isActive: true,
      categoryAttributes: attributes.map(attribute => ({
        categoryId: 'steel', attributeId: attribute.id, isRequired: true,
        isHardConstraint: attribute.id === 'diameter' || attribute.id === 'ribbed',
        attribute: { ...attribute, name: attribute.code, enumOptions: [...attribute.enumOptions] },
      })),
    },
  };
}

const requested = material({ diameter: 16, ribbed: true });
const req = (...rules: unknown[]) => ({ version: 1, attributes: rules });

describe('typed technical requirements', () => {
  it('supports numeric equality, minimum, maximum, and inclusive range', () => {
    for (const rule of [
      { operator: 'eq', value: 16 }, { operator: 'min', value: 16 },
      { operator: 'max', value: 16 }, { operator: 'range', min: 16, max: 20 },
    ]) {
      const compiled = compileRequirements(req({ attributeId: 'diameter', unit: 'mm', ...rule }), requested);
      expect(compiled.evaluate(requested).compatible).toBe(true);
      expect(compiled.evaluate(material({ diameter: 20, ribbed: true })).compatible).toBe(false);
    }
  });

  it('normalizes String equality and validates Boolean and enum preferences', () => {
    const compiled = compileRequirements(req(
      { attributeId: 'finish', operator: 'eq', value: 'ＭＡＴＴＥ   BLACK' },
      { attributeId: 'coating', operator: 'in', values: ['epoxy', 'bare'] },
      { attributeId: 'ribbed', operator: 'eq', value: true },
    ), requested);
    expect(compiled.evaluate(material({ diameter: 16, ribbed: true, finish: 'Matte black', coating: 'epoxy' }))).toMatchObject({
      compatible: true, preference: 1,
    });
    expect(compiled.evaluate(material({ diameter: 16, ribbed: true, coating: 'epoxy' }))).toMatchObject({
      compatible: true, preference: 0.5,
    });
    expect(compiled.evaluate(material({ diameter: 16, ribbed: false })).compatible).toBe(false);
  });

  it.each([
    req({ attributeId: 'diameter', operator: 'eq', value: 16, unit: 'cm' }),
    req({ attributeId: 'diameter', operator: 'eq', value: '16', unit: 'mm' }),
    req({ attributeId: 'diameter', operator: 'range', min: 19, max: 16, unit: 'mm' }),
    req({ attributeId: 'diameter', operator: 'min', value: Infinity, unit: 'mm' }),
    req({ attributeId: 'coating', operator: 'in', values: ['paint'] }),
    req({ attributeId: 'coating', operator: 'max', value: 3 }),
    req({ attributeId: 'ribbed', operator: 'eq', value: 'true' }),
    req({ attributeId: 'unknown', operator: 'eq', value: 16 }),
    req(...Array(2).fill({ attributeId: 'coating', operator: 'eq', value: 'bare' })),
    '{"version":1}',
    { version: 2, attributes: [] },
  ].map(value => [value]))('rejects malformed or invalid requirements %#', (value) => {
    expect(() => parseRequirements(value, requested)).toThrow();
  });

  it('fails safely on missing mandatory attributes and contradictory explicit requirements', () => {
    expect(() => compileRequirements(null, material({ diameter: 16 }))).toThrow('lacks a valid mandatory specification');
    expect(() => compileRequirements(req({ attributeId: 'diameter', operator: 'min', value: 18, unit: 'mm' }), requested))
      .toThrow('conflicts with the mandatory specification');
    const compiled = compileRequirements(null, requested);
    expect(compiled.evaluate(material({ diameter: 16 })).compatible).toBe(false);
    expect(compiled.evaluate({ ...requested, baseUnit: 'piece' }).compatible).toBe(false);
  });
});

describe('scoring primitives', () => {
  it('uses deterministic Haversine distance and missing-coordinate handling', () => {
    const a = { latitude: new Prisma.Decimal(0), longitude: new Prisma.Decimal(0) };
    const b = { ...a, longitude: new Prisma.Decimal(1) };
    expect(distanceKm(a, b)).toBeCloseTo(111.195, 3);
    expect(distanceKm(a, a)).toBe(0);
    expect(distanceKm(a, { ...b, longitude: null })).toBeNull();
  });

  it('applies the respective weights and does not treat missing distance as zero kilometres', () => {
    const stock = { preference: 0.5, exact: true, eligible: new Prisma.Decimal(50), demand: new Prisma.Decimal(100),
      location: 'SAME_SITE' as const, distance: null, daysToExpiry: 9, cosine: 0.5 };
    expect(scoreCandidate({ ...stock, mode: 'STANDARD' })).toEqual({
      score: 72, breakdown: { technical: 30, exactMaterial: 20, quantity: 7.5, location: 10, distance: 0, expiry: 4.5, semantic: 0 },
    });
    expect(scoreCandidate({ ...stock, mode: 'AI_ASSISTED' }).score).toBe(70.75);
  });

  it('computes and normalizes cosine while rejecting invalid vectors or non-finite scores', () => {
    expect(cosine(Float32Array.of(1, 1), Float32Array.of(-1, -1))).toBe(-1);
    expect(normalizedSimilarity(-0.5)).toBe(0.25);
    expect(() => cosine(Float32Array.of(0), Float32Array.of(1))).toThrow('Invalid embedding');
    expect(() => normalizedSimilarity(NaN)).toThrow('Invalid cosine');
  });
});
