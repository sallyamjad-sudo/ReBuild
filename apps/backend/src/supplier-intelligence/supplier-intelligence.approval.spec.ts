import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthorizationService } from '../auth/authorization.service.js';
import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { SupplierIntelligenceService } from './supplier-intelligence.service.js';

const quoteInput = {
  offerId: 'offer-1', dispatchLocationId: 'dispatch-1', reference: 'SYN-Q-1',
  currencyCode: 'SAR', unit: 'kg', unitPrice: '12.50', minimumQuantity: '1',
  handlingFee: '0', deliveryFee: '0', deliveryIncludesTransport: true,
  validFrom: '2026-12-01T00:00:00.000Z', validUntil: '2027-12-01T00:00:00.000Z',
};

function fixture() {
  const state: { quotations: Array<Record<string, unknown>> } = { quotations: [] };
  const quote = {
    id: 'quote-1', approvedAt: null as Date | null, approvedById: null as string | null,
    revokedAt: null, validFrom: new Date('2026-12-01T00:00:00Z'),
    validUntil: new Date('2027-12-01T00:00:00Z'), unit: 'kg',
    unitPrice: new Prisma.Decimal('12.50'), minimumQuantity: new Prisma.Decimal('1'),
    handlingFee: new Prisma.Decimal('0'), deliveryFee: new Prisma.Decimal('0'),
    deliveryIncludesTransport: true,
    dispatchLocation: { companyId: 'company-1', supplierId: 'supplier-1', verifiedAt: new Date(), verifiedById: 'verifier', revokedAt: null },
    offer: { supplierId: 'supplier-1', material: { baseUnit: 'kg' } },
  };
  const tx = {
    supplierQuotation: {
      findFirst: vi.fn(async () => null as typeof quote | null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        state.quotations.push(data);
        return { id: 'quote-created', ...data };
      }),
      updateMany: vi.fn(async ({ data }: { data: { approvedAt: Date; approvedById: string } }) => {
        quote.approvedAt = data.approvedAt;
        quote.approvedById = data.approvedById;
        return { count: 1 };
      }),
      findUniqueOrThrow: vi.fn(async () => quote),
    },
    supplierQuantityCommitment: { findFirst: vi.fn(async () => ({ id: 'commitment-1' })) },
    purchaseOrderItem: { findFirst: vi.fn(async () => null) },
    auditLog: {
      findFirst: vi.fn(async () => ({ actorUserId: 'creator-1' })),
      create: vi.fn(async () => ({})),
    },
  };
  const prisma = {
    supplierMaterialOffer: {
      findFirst: vi.fn(async () => ({
        id: 'offer-1', supplierId: 'supplier-1', material: { baseUnit: 'kg' },
      })),
    },
    fulfillmentLocation: {
      findFirst: vi.fn(async () => ({ id: 'dispatch-1' })),
    },
    supplierQuotation: {
      findFirst: vi.fn(async () => quote),
    },
    $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => {
      const before = structuredClone({ quotations: state.quotations, approvedAt: quote.approvedAt, approvedById: quote.approvedById });
      try {
        return await callback(tx);
      } catch (error) {
        state.quotations = before.quotations;
        quote.approvedAt = before.approvedAt;
        quote.approvedById = before.approvedById;
        throw error;
      }
    }),
  };
  const authorization = { assertPermission: vi.fn(async () => undefined) };
  return {
    service: new SupplierIntelligenceService(prisma as unknown as PrismaService, authorization as unknown as AuthorizationService),
    prisma, tx, authorization, quote, state,
  };
}

describe('SupplierIntelligenceService quotation approval', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('creates an unapproved quotation under the explicit company grant and records its creator', async () => {
    const f = fixture();
    const result = await f.service.createQuotation('creator-1', 'company-1', quoteInput);
    expect(f.authorization.assertPermission).toHaveBeenCalledWith('creator-1', 'supplier_quotation.create', { companyId: 'company-1' });
    expect(f.prisma.supplierMaterialOffer.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'offer-1', isActive: true, supplier: { companyId: 'company-1', status: 'ACTIVE' } } }));
    expect(f.tx.supplierQuotation.create).toHaveBeenCalledOnce();
    expect(f.tx.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ actorUserId: 'creator-1', action: 'SUPPLIER_QUOTATION_CREATED' }) }));
    expect(result).toMatchObject({ id: 'quote-created' });
    expect(result).not.toHaveProperty('approvedAt');
  });

  it('rejects a user without the company quotation grant before reading suppliers', async () => {
    const f = fixture();
    f.authorization.assertPermission.mockRejectedValueOnce(Object.assign(new Error('forbidden'), { status: 403 }));
    await expect(f.service.createQuotation('outsider', 'company-2', quoteInput)).rejects.toMatchObject({ status: 403 });
    expect(f.prisma.supplierMaterialOffer.findFirst).not.toHaveBeenCalled();
    expect(f.tx.supplierQuotation.create).not.toHaveBeenCalled();
  });

  it('enforces the company grant with the real AuthorizationService', async () => {
    const f = fixture();
    const authorizationDb = {
      companyMember: {
        findMany: vi.fn(async ({ where }: { where: { userId: string; companyId?: string } }) =>
          where.userId === 'creator-1' && (!where.companyId || where.companyId === 'company-1')
            ? [{
                companyId: 'company-1',
                roleAssignments: [{
                  scopeType: 'COMPANY', projectId: null, siteId: null, expiresAt: null,
                  project: null, site: null,
                  role: { companyId: 'company-1', rolePermissions: [{ permission: { code: 'supplier_quotation.create' } }] },
                }],
              }]
            : [],
        ),
      },
    };
    const service = new SupplierIntelligenceService(
      f.prisma as unknown as PrismaService,
      new AuthorizationService(authorizationDb as unknown as PrismaService),
    );
    await expect(service.createQuotation('creator-1', 'company-1', quoteInput)).resolves.toMatchObject({ id: 'quote-created' });
    await expect(service.createQuotation('creator-1', 'company-2', quoteInput)).rejects.toMatchObject({ status: 403 });
    expect(f.tx.supplierQuotation.create).toHaveBeenCalledOnce();
  });

  it('requires valid same-company supplier dispatch and matching units', async () => {
    const f = fixture();
    f.prisma.fulfillmentLocation.findFirst.mockResolvedValueOnce(null);
    await expect(f.service.createQuotation('creator-1', 'company-1', quoteInput)).rejects.toMatchObject({ status: 400 });
    f.prisma.fulfillmentLocation.findFirst.mockResolvedValueOnce({ id: 'foreign-dispatch' });
    f.prisma.supplierMaterialOffer.findFirst.mockResolvedValueOnce({ id: 'offer-1', supplierId: 'supplier-1', material: { baseUnit: 'each' } });
    await expect(f.service.createQuotation('creator-1', 'company-1', quoteInput)).rejects.toMatchObject({ status: 400 });
    expect(f.tx.supplierQuotation.create).not.toHaveBeenCalled();
  });

  it('approves only a valid quotation by a different permitted user and rejects a repeated transition', async () => {
    const f = fixture();
    f.tx.supplierQuotation.findFirst.mockResolvedValueOnce(f.quote);
    await expect(f.service.approveQuotation('checker-1', 'company-1', 'quote-1', 'Verified synthetic evidence')).resolves.toMatchObject({ approvedById: 'checker-1' });
    expect(f.authorization.assertPermission).toHaveBeenCalledWith('checker-1', 'supplier_quotation.approve', { companyId: 'company-1' });
    expect(f.tx.auditLog.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ companyId: 'company-1', entityId: 'quote-1' }) }));
    f.quote.approvedAt = new Date();
    f.quote.approvedById = 'checker-1';
    f.tx.supplierQuotation.findFirst.mockResolvedValueOnce(f.quote);
    await expect(f.service.approveQuotation('checker-1', 'company-1', 'quote-1', 'retry')).rejects.toMatchObject({ status: 409 });
  });

  it('rejects self-approval, missing creator evidence and cross-company quotations', async () => {
    const f = fixture();
    f.tx.supplierQuotation.findFirst.mockResolvedValueOnce(f.quote);
    f.tx.auditLog.findFirst.mockResolvedValueOnce({ actorUserId: 'checker-1' });
    await expect(f.service.approveQuotation('checker-1', 'company-1', 'quote-1', 'self')).rejects.toMatchObject({ status: 403 });
    f.tx.supplierQuotation.findFirst.mockResolvedValueOnce(f.quote);
    f.tx.auditLog.findFirst.mockResolvedValueOnce(null);
    await expect(f.service.approveQuotation('checker-1', 'company-1', 'quote-1', 'missing evidence')).rejects.toMatchObject({ status: 409 });
    f.prisma.supplierQuotation.findFirst.mockResolvedValueOnce(null);
    await expect(f.service.approveQuotation('checker-1', 'company-2', 'quote-1', 'foreign')).rejects.toMatchObject({ status: 404 });
    expect(f.tx.supplierQuotation.updateMany).not.toHaveBeenCalled();
  });

  it('uses a conditional approval transition to reject a concurrent approver', async () => {
    const f = fixture();
    f.tx.supplierQuotation.findFirst.mockResolvedValueOnce(f.quote);
    f.tx.supplierQuotation.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(f.service.approveQuotation('checker-1', 'company-1', 'quote-1', 'race')).rejects.toMatchObject({ status: 409 });
    expect(f.tx.supplierQuotation.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'quote-1', approvedAt: null, approvedById: null, revokedAt: null } }));
    expect(f.tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('rolls back the quotation approval when its audit write fails', async () => {
    const f = fixture();
    f.tx.supplierQuotation.findFirst.mockResolvedValueOnce(f.quote);
    const original = f.tx.auditLog.create.getMockImplementation();
    f.tx.auditLog.create.mockImplementationOnce(async () => {
      await original?.();
      throw new Error('synthetic audit write failure');
    });
    await expect(f.service.approveQuotation('checker-1', 'company-1', 'quote-1', 'approve')).rejects.toThrow('synthetic audit write failure');
    expect(f.quote.approvedAt).toBeNull();
    expect(f.quote.approvedById).toBeNull();
  });
});
