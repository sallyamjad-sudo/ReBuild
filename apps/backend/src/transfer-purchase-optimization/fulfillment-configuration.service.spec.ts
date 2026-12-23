import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthorizationService } from '../auth/authorization.service.js';
import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { FulfillmentConfigurationService } from './fulfillment-configuration.service.js';

const rateInput = {
  materialId: 'material-1', originId: 'origin-1', destinationId: 'destination-1',
  vehicleProfile: 'truck', currencyCode: 'SAR', capacityQuantity: '10',
  fixedChargePerTrip: '20', handlingSeconds: 30,
  effectiveFrom: '2026-12-01T00:00:00.000Z', effectiveUntil: '2027-12-01T00:00:00.000Z',
};

function fixture() {
  const state: { locations: Array<Record<string, unknown>>; rates: Array<Record<string, unknown>> } = { locations: [], rates: [] };
  const rate = {
    id: 'rate-1', companyId: 'company-1', materialId: 'material-1', originId: 'origin-1', destinationId: 'destination-1',
    vehicleProfile: 'truck', currencyCode: 'SAR', capacityQuantity: new Prisma.Decimal('10'),
    fixedChargePerTrip: new Prisma.Decimal('20'), chargePerKilometer: null,
    handlingPerUnit: null, deliveryChargePerTrip: null, handlingSeconds: 30,
    effectiveFrom: new Date('2026-12-01T00:00:00Z'), effectiveUntil: new Date('2027-12-01T00:00:00Z'),
    approvedAt: null as Date | null, approvedById: null as string | null, revokedAt: null,
    material: { isActive: true },
    origin: { verifiedAt: new Date('2026-12-01T00:00:00Z'), verifiedById: 'verifier', revokedAt: null },
    destination: { verifiedAt: new Date('2026-12-01T00:00:00Z'), verifiedById: 'verifier', revokedAt: null },
  };
  const tx = {
    fulfillmentLocation: {
      findFirst: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `loc-${state.locations.length + 1}`, ...data };
        state.locations.push(row);
        return row;
      }),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'existing-location', ...data })),
    },
    fulfillmentRate: {
      findFirst: vi.fn(async () => null as typeof rate | null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        state.rates.push(data);
        return { id: 'rate-created', ...data };
      }),
      updateMany: vi.fn(async ({ data }: { data: { approvedAt: Date; approvedById: string } }) => {
        rate.approvedAt = data.approvedAt;
        rate.approvedById = data.approvedById;
        return { count: 1 };
      }),
      findUniqueOrThrow: vi.fn(async () => rate),
    },
    auditLog: {
      findFirst: vi.fn(async () => ({ actorUserId: 'maker-1' })),
      create: vi.fn(async () => ({})),
    },
  };
  const prisma = {
    site: { findFirst: vi.fn(async () => ({ id: 'site-1', projectId: 'project-1' })) },
    warehouse: { findFirst: vi.fn(async () => null) },
    material: { findFirst: vi.fn(async () => ({ id: 'material-1' })) },
    fulfillmentLocation: {
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => [{ id: 'origin-1' }, { id: 'destination-1' }]),
    },
    fulfillmentRate: { findFirst: vi.fn(async () => null) },
    $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => {
      const before = structuredClone({ rates: state.rates, approvedAt: rate.approvedAt, approvedById: rate.approvedById });
      try {
        return await callback(tx);
      } catch (error) {
        state.rates = before.rates;
        rate.approvedAt = before.approvedAt;
        rate.approvedById = before.approvedById;
        throw error;
      }
    }),
  };
  const authorization = { assertPermission: vi.fn(async () => undefined) };
  const service = new FulfillmentConfigurationService(prisma as unknown as PrismaService, authorization as unknown as AuthorizationService);
  return { service, prisma, tx, authorization, rate, state };
}

function scopedGrant(userId: string, companyId: string, projectId: string, codes: string[], scopeType: 'PROJECT' | 'SITE' = 'PROJECT', siteId = 'site-1') {
  const assignment = {
    scopeType, projectId: scopeType === 'PROJECT' ? projectId : null,
    siteId: scopeType === 'SITE' ? siteId : null, expiresAt: null,
    project: scopeType === 'PROJECT' ? { companyId } : null,
    site: scopeType === 'SITE' ? { projectId, project: { companyId } } : null,
    role: { companyId, rolePermissions: codes.map((code) => ({ permission: { code } })) },
  };
  return {
    companyMember: {
      findMany: vi.fn(async ({ where }: { where: { userId: string; companyId?: string } }) =>
        where.userId === userId && (!where.companyId || where.companyId === companyId)
          ? [{ companyId, roleAssignments: [assignment] }]
          : [],
      ),
    },
  };
}

describe('FulfillmentConfigurationService', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('verifies a site location only with a matching project-scoped grant', async () => {
    const f = fixture();
    const scoped = new FulfillmentConfigurationService(
      f.prisma as unknown as PrismaService,
      new AuthorizationService(scopedGrant('inventory-1', 'company-1', 'project-1', ['fulfillment.location.verify']) as unknown as PrismaService),
    );
    await expect(scoped.verifyLocation('inventory-1', 'company-1', { siteId: 'site-1', latitude: '24.7', longitude: '46.6' })).resolves.toMatchObject({ companyId: 'company-1', siteId: 'site-1' });
    expect(f.authorization.assertPermission).not.toHaveBeenCalled();
    const siteOnly = new FulfillmentConfigurationService(
      f.prisma as unknown as PrismaService,
      new AuthorizationService(scopedGrant('site-operator', 'company-1', 'project-1', ['fulfillment.location.verify'], 'SITE', 'site-1') as unknown as PrismaService),
    );
    f.prisma.site.findFirst.mockResolvedValueOnce({ id: 'site-2', projectId: 'project-1' });
    await expect(siteOnly.verifyLocation('site-operator', 'company-1', { siteId: 'site-2', latitude: '24.7', longitude: '46.6' })).rejects.toMatchObject({ status: 403 });
    expect(f.tx.fulfillmentLocation.create).toHaveBeenCalledOnce();
  });

  it('rejects a location outside the requested company before writing', async () => {
    const f = fixture();
    f.prisma.site.findFirst.mockResolvedValueOnce(null);
    await expect(f.service.verifyLocation('user', 'company-2', { siteId: 'site-1', latitude: '24.7', longitude: '46.6' })).rejects.toMatchObject({ status: 404 });
    expect(f.authorization.assertPermission).not.toHaveBeenCalled();
    expect(f.tx.fulfillmentLocation.create).not.toHaveBeenCalled();
  });

  it('creates a transport rate only with active material and two verified same-company locations', async () => {
    const f = fixture();
    await expect(f.service.createRate('maker-1', 'company-1', rateInput)).resolves.toMatchObject({ id: 'rate-created' });
    expect(f.authorization.assertPermission).toHaveBeenCalledWith('maker-1', 'fulfillment.rate.create', { companyId: 'company-1' });
    expect(f.prisma.fulfillmentLocation.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ companyId: 'company-1', verifiedById: { not: null }, revokedAt: null }) }));
    expect(f.tx.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ actorUserId: 'maker-1', action: 'FULFILLMENT_RATE_CREATED' }) }));
    f.prisma.fulfillmentLocation.findMany.mockResolvedValueOnce([]);
    await expect(f.service.createRate('maker-1', 'company-1', { ...rateInput, originId: 'unverified' })).rejects.toMatchObject({ status: 409 });
  });

  it('rejects zero capacity, negative charges, invalid decimals and stale intervals', async () => {
    const f = fixture();
    await expect(f.service.createRate('maker-1', 'company-1', { ...rateInput, capacityQuantity: '0' })).rejects.toMatchObject({ status: 400 });
    await expect(f.service.createRate('maker-1', 'company-1', { ...rateInput, fixedChargePerTrip: '-1' })).rejects.toMatchObject({ status: 400 });
    await expect(f.service.createRate('maker-1', 'company-1', { ...rateInput, capacityQuantity: 'oops' })).rejects.toMatchObject({ status: 400 });
    await expect(f.service.createRate('maker-1', 'company-1', { ...rateInput, effectiveFrom: '2025-01-01T00:00:00Z', effectiveUntil: '2025-06-01T00:00:00Z' })).rejects.toMatchObject({ status: 400 });
    expect(f.tx.fulfillmentRate.create).not.toHaveBeenCalled();
  });

  it('approves a current rate only through a different authorized checker', async () => {
    const f = fixture();
    f.tx.fulfillmentRate.findFirst.mockResolvedValueOnce(f.rate);
    await expect(f.service.approveRate('checker-1', 'company-1', 'rate-1', 'Verified rate evidence')).resolves.toMatchObject({ approvedById: 'checker-1' });
    expect(f.authorization.assertPermission).toHaveBeenCalledWith('checker-1', 'fulfillment.rate.approve', { companyId: 'company-1' });
    expect(f.tx.auditLog.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ companyId: 'company-1', entityId: 'rate-1' }) }));
  });

  it('rejects self-approval, cross-company ids, and repeated/stale transitions', async () => {
    const f = fixture();
    f.tx.fulfillmentRate.findFirst.mockResolvedValueOnce(f.rate);
    f.tx.auditLog.findFirst.mockResolvedValueOnce({ actorUserId: 'checker-1' });
    await expect(f.service.approveRate('checker-1', 'company-1', 'rate-1', 'self')).rejects.toMatchObject({ status: 403 });
    f.tx.fulfillmentRate.findFirst.mockResolvedValueOnce(f.rate);
    f.tx.auditLog.findFirst.mockResolvedValueOnce(null);
    await expect(f.service.approveRate('checker-1', 'company-1', 'rate-1', 'missing creator')).rejects.toMatchObject({ status: 409 });
    f.tx.fulfillmentRate.findFirst.mockResolvedValueOnce(null);
    await expect(f.service.approveRate('checker-1', 'company-2', 'rate-1', 'foreign')).rejects.toMatchObject({ status: 404 });
    f.tx.fulfillmentRate.findFirst.mockResolvedValueOnce({ ...f.rate, approvedAt: new Date(), approvedById: 'checker-1' });
    await expect(f.service.approveRate('checker-1', 'company-1', 'rate-1', 'repeat')).rejects.toMatchObject({ status: 409 });
    expect(f.tx.fulfillmentRate.updateMany).not.toHaveBeenCalled();
  });

  it('uses a conditional rate transition to reject a concurrent approver', async () => {
    const f = fixture();
    f.tx.fulfillmentRate.findFirst.mockResolvedValueOnce(f.rate);
    f.tx.fulfillmentRate.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(f.service.approveRate('checker-1', 'company-1', 'rate-1', 'race')).rejects.toMatchObject({ status: 409 });
    expect(f.tx.fulfillmentRate.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'rate-1', companyId: 'company-1', approvedAt: null, approvedById: null, revokedAt: null } }));
    expect(f.tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('rolls back approval when the audit write fails', async () => {
    const f = fixture();
    f.tx.fulfillmentRate.findFirst.mockResolvedValueOnce(f.rate);
    f.tx.auditLog.create.mockRejectedValueOnce(new Error('synthetic audit failure'));
    await expect(f.service.approveRate('checker-1', 'company-1', 'rate-1', 'approve')).rejects.toThrow('synthetic audit failure');
    expect(f.rate.approvedAt).toBeNull();
    expect(f.rate.approvedById).toBeNull();
  });
});
