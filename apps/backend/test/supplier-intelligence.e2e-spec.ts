import { membershipFixture } from './membership-fixture.js';
import { randomBytes } from 'node:crypto';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { Prisma } from '../src/generated/prisma/client.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const companyId = '550e8400-e29b-41d4-a716-446655440001';
const projectId = '550e8400-e29b-41d4-a716-446655440002';
const otherProject = '550e8400-e29b-41d4-a716-446655440003';
const supplierId = '550e8400-e29b-41d4-a716-446655440004';
const foreignProject = '550e8400-e29b-41d4-a716-446655440006';
const otherCompany = '550e8400-e29b-41d4-a716-446655440005';
const comparison = (company = companyId) =>
  '/companies/' + company + '/supplier-intelligence/compare';
const scorecard = (project = projectId) =>
  '/projects/' + project + '/suppliers/' + supplierId + '/scorecard';
const input = {
  materialId: supplierId,
  requiredQuantity: '1.001',
  currencyCode: 'USD',
};

describe('Supplier intelligence HTTP', () => {
  let app: INestApplication;
  let token: string;
  let active: boolean;
  let scope: 'COMPANY' | 'PROJECT';
  let permission: boolean;
  const findOffers = vi.fn().mockResolvedValue([]);
  const findOrders = vi.fn().mockResolvedValue([]);
  const prisma = {
    user: {
      findUnique: async () => ({
        id: 'user',
        status: active ? 'ACTIVE' : 'INACTIVE',
      }),
    },
    project: {
      findUnique: async ({ where }: { where: { id: string } }) => ({
        companyId: where.id === foreignProject ? otherCompany : companyId,
      }),
    },
    companyMember: membershipFixture(async ({
        where,
      }: {
        where: { companyId_userId: { companyId: string } };
      }) =>
        where.companyId_userId.companyId === companyId
          ? {
              status: 'ACTIVE',
              company: { status: 'ACTIVE' },
              roleAssignments: [
                {
                  scopeType: scope,
                  projectId,
                  expiresAt: null,
                  role: {
                    isActive: true,
                    companyId,
                    rolePermissions: [
                      {
                        permission: {
                          code: 'supplier-intelligence.read',
                          isActive: permission,
                        },
                      },
                    ],
                  },
                },
              ],
            }
          : null),
    material: {
      findFirst: async () => ({ id: input.materialId, baseUnit: 'kg' }),
    },
    supplierMaterialOffer: { findMany: findOffers },
    purchaseOrder: { findMany: findOrders },
  };

  beforeEach(async () => {
    vi.stubEnv('JWT_SECRET', randomBytes(32).toString('hex'));
    vi.clearAllMocks();
    findOffers.mockResolvedValue([]);
    findOrders.mockResolvedValue([]);
    active = true;
    scope = 'COMPANY';
    permission = true;
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .compile();
    token = module.get(JwtService).sign({ sub: 'user' });
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  });

  afterEach(async () => {
    try {
      await app?.close();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('rejects missing and invalid JWTs and inactive users before supplier reads', async () => {
    const post = () =>
      request(app.getHttpServer()).post(comparison()).send(input);
    await post().expect(401);
    await post().auth('invalid', { type: 'bearer' }).expect(401);
    active = false;
    await post().auth(token, { type: 'bearer' }).expect(401);
    expect(findOffers).not.toHaveBeenCalled();
  });

  it('denies missing permission, foreign companies and project-scoped quote reads', async () => {
    const post = (company?: string) =>
      request(app.getHttpServer())
        .post(comparison(company))
        .auth(token, { type: 'bearer' })
        .send(input);
    permission = false;
    await post().expect(403);
    permission = true;
    await post(otherCompany).expect(403);
    scope = 'PROJECT';
    await post().expect(403);
    expect(findOffers).not.toHaveBeenCalled();
  });

  it('accepts scoped comparison and rejects client scope, invalid precision and ambiguous deadlines', async () => {
    const post = (body: object) =>
      request(app.getHttpServer())
        .post(comparison())
        .auth(token, { type: 'bearer' })
        .send(body);
    await post({ ...input, companyId: otherCompany }).expect(400);
    await post({ ...input, requiredQuantity: '1.0001' }).expect(400);
    await post({ ...input, deadline: '2026-12-31' }).expect(400);
    expect(findOffers).not.toHaveBeenCalled();
    await post(input)
      .expect(201)
      .expect(({ body }) => {
        expect(body).toMatchObject({
          candidates: [],
          ranking: [],
          recommendation: null,
        });
      });
  });

  it('returns authorized comparison evidence without private supplier or routing fields', async () => {
    const offer = {
      supplier: {
        id: supplierId,
        name: 'Synthetic supplier',
        contactEmail: 'private@example.test',
        contactPhone: 'private-phone',
      },
      estimatedLeadTimeDays: 2,
      minimumOrderQuantity: new Prisma.Decimal(0),
      quotations: [
        {
          id: 'quote',
          unit: 'kg',
          currencyCode: 'USD',
          unitPrice: new Prisma.Decimal(1),
          minimumQuantity: new Prisma.Decimal(0),
          approvedAt: new Date('2026-01-01T00:00:00Z'),
          validUntil: new Date('2027-01-01T00:00:00Z'),
          handlingFee: new Prisma.Decimal(0),
          deliveryFee: new Prisma.Decimal(0),
          deliveryIncludesTransport: true,
          dispatchLocation: { supplierId, latitude: 24, longitude: 46 },
          routeGeometry: { type: 'LineString' },
          commitments: [
            {
              id: 'commitment',
              remainingQuantity: new Prisma.Decimal(2),
              procurementLines: [{ orderedQuantity: new Prisma.Decimal("0.5") }],
              confirmedQuantity: new Prisma.Decimal(2),
              confirmedAt: new Date('2026-01-01T00:00:00Z'),
              readyAt: new Date('2026-01-02T00:00:00Z'),
              expiresAt: new Date('2027-01-01T00:00:00Z'),
            },
          ],
        },
      ],
    };
    findOffers.mockResolvedValue([offer]);
    const before = JSON.stringify(offer);
    const { body, text } = await request(app.getHttpServer())
      .post(comparison())
      .auth(token, { type: 'bearer' })
      .send(input)
      .expect(201);
    expect(body.recommendation).toMatchObject({
      quotationId: 'quote',
      total: '1.001',
    });
    expect(text).not.toMatch(
      /private@example|private-phone|latitude|longitude|routeGeometry|dispatchLocation/,
    );
    expect(JSON.stringify(offer)).toBe(before);
  });
  it('checks project scope before reading project order evidence', async () => {
    scope = 'PROJECT';
    const get = (project?: string) =>
      request(app.getHttpServer())
        .get(scorecard(project))
        .auth(token, { type: 'bearer' });
    await get(otherProject).expect(403);
    await get(foreignProject).expect(403);
    expect(findOrders).not.toHaveBeenCalled();
    await get().expect(404);
    const orders = [
      {
        id: 'issued-order',
        privateNotes: 'private purchase details',
        issuedAt: new Date('2026-01-01T00:00:00Z'),
        expectedDeliveryDate: null,
        supplier: {
          id: supplierId,
          name: 'Synthetic supplier',
          contactPhone: 'private-phone',
        },
        purchaseOrderItems: [],
      },
    ];
    findOrders.mockResolvedValue(orders);
    const before = JSON.stringify(orders);
    const { body, text } = await get().expect(200);
    expect(body.orderHistory).toMatchObject({
      count: 1,
      orders: [{ id: 'issued-order' }],
    });
    expect(body.fulfillment.status).toBe('INSUFFICIENT_DATA');
    expect(text).not.toMatch(/private purchase details|private-phone/);
    expect(findOrders).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ projectId, companyId, supplierId }),
      }),
    );
    expect(JSON.stringify(orders)).toBe(before);
  });
});
