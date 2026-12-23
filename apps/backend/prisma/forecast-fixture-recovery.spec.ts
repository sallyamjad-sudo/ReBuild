import { describe, expect, it } from 'vitest';
import { Prisma } from '../src/generated/prisma/client.js';
import { decideForecastFixtureRecovery } from './forecast-fixture-recovery.js';

const todayStart = new Date('2026-12-23T00:00:00.000Z');
const expectedAt = new Date('2026-11-04T12:00:00.000Z');
const marker = '[SYNTHETIC_DEMAND_FORECAST_TOWER_STEEL_V1] week-05';
const recoveryMarker = `${marker}|fixture-start=2026-10-28T00:00:00.000Z`;
const row = {
  companyId: 'company', projectId: 'tower', siteId: 'site', requestedById: 'actor',
  status: 'SUBMITTED', notes: marker, createdAt: expectedAt,
  materialRequestItems: [{ materialId: 'steel', unit: 'kg', requestedQuantity: new Prisma.Decimal('2') }],
};

function decide(overrides: Partial<typeof row> = {}) {
  return decideForecastFixtureRecovery({
    row: { ...row, ...overrides }, marker, recoveryMarker, companyId: 'company', projectId: 'tower',
    siteId: 'site', actorId: 'actor', materialId: 'steel', quantity: '2', unit: 'kg',
    expectedAt, todayStart,
  });
}

describe('synthetic forecasting fixture recovery', () => {
  it('reuses a fully submitted record at the stable historical timestamp', () => {
    expect(decide()).toBe('reuse');
  });

  it('recovers a request created or submitted before historical timestamping', () => {
    expect(decide({ status: 'DRAFT', createdAt: new Date('2026-12-23T12:00:00Z') })).toBe('recover');
    expect(decide({ status: 'SUBMITTED', createdAt: new Date('2026-12-23T12:00:00Z') })).toBe('recover');
    expect(decide({ status: 'DRAFT', createdAt: new Date('2026-12-01T12:00:00Z'), notes: recoveryMarker })).toBe('recover');
  });

  it('rejects another tenant, project, site, actor, marker, item, quantity or unit', () => {
    expect(decide({ companyId: 'foreign' })).toBe('conflict');
    expect(decide({ projectId: 'other-project' })).toBe('conflict');
    expect(decide({ siteId: 'other-site' })).toBe('conflict');
    expect(decide({ requestedById: 'other-actor' })).toBe('conflict');
    expect(decide({ notes: `${marker}-collision` })).toBe('conflict');
    expect(decide({ materialRequestItems: [{ ...row.materialRequestItems[0]!, materialId: 'other' }] })).toBe('conflict');
    expect(decide({ materialRequestItems: [{ ...row.materialRequestItems[0]!, requestedQuantity: new Prisma.Decimal('3') }] })).toBe('conflict');
    expect(decide({ materialRequestItems: [{ ...row.materialRequestItems[0]!, unit: 'each' }] })).toBe('conflict');
    expect(decide({ status: 'APPROVED', createdAt: new Date('2026-12-23T12:00:00Z') })).toBe('conflict');
  });
});
