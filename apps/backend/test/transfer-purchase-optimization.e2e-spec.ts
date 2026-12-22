import { MatchConfirmationService } from '../src/material-matching/match-confirmation.service.js';
import { membershipFixture } from './membership-fixture.js';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthorizationService } from '../src/auth/authorization.service.js';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard.js';
import { AuthorizationScopeService } from '../src/auth/scopes/authorization-scope.service.js';
import { Prisma } from '../src/generated/prisma/client.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { RoutingProvider } from '../src/transfer-purchase-optimization/routing.provider.js';
import { TransferPurchaseOptimizationController } from '../src/transfer-purchase-optimization/transfer-purchase-optimization.controller.js';
import { TransferPurchaseOptimizationService } from '../src/transfer-purchase-optimization/transfer-purchase-optimization.service.js';

const id = '550e8400-e29b-41d4-a716-446655440001';
const path = '/material-request-items/' + id + '/optimization-runs';
const scope = { companyId: 'company', projectId: 'project', siteId: 'site' };
const related = {
  status: 'SUBMITTED',
  ...scope,
  project: { companyId: scope.companyId },
  site: {status:'ACTIVE', projectId: scope.projectId, project: { status:'ACTIVE', companyId: scope.companyId },
    fulfillmentLocation: null,
  },
};
const model = {
  request: related,
  material: { isActive:true, baseUnit: 'kg', category:{isActive:true,categoryAttributes:[]}, materialAttributeValues:[] },
  unit: 'kg',
  materialDemands: [], requestedQuantity: new Prisma.Decimal(2),
};
const create = vi.fn();
const findItem = vi.fn();
const findUser = vi.fn();
const findRun = vi.fn();
const findMembership = vi.fn();
const routing = { getRoute: vi.fn() };

function membership(
  projectId: string,
  companyId = scope.companyId,
  permission = 'optimization.run',
) {
  return {
    status: 'ACTIVE',
    company: { status: 'ACTIVE' },
    roleAssignments: [
      {
        scopeType: 'PROJECT',
        projectId,
        expiresAt: null,
        role: {
          companyId,
          isActive: true,
          rolePermissions: [
            { permission: { code: permission, isActive: true } },
          ],
        },
      },
    ],
  };
}

describe('Transfer and purchase HTTP', () => {
  let app: INestApplication;
  let token: string;

  beforeEach(async () => {
    vi.resetAllMocks();
    findUser.mockResolvedValue({ id, status: 'ACTIVE' });
    findItem.mockResolvedValue(model);
    findMembership.mockResolvedValue(membership(scope.projectId));
    create.mockResolvedValue({ id: 'run-id' });
    const module = await Test.createTestingModule({
      imports: [JwtModule.register({ secret: 'optimization-test-only' })],
      controllers: [TransferPurchaseOptimizationController],
      providers: [
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        AuthorizationScopeService,
        AuthorizationService,
        TransferPurchaseOptimizationService, MatchConfirmationService,
        { provide: RoutingProvider, useValue: routing },
        {
          provide: PrismaService,
          useValue: {
            user: {
              findUnique: findUser,
            },
            materialRequestItem: {
              findUnique: vi.fn().mockResolvedValue({ requestId: 'request' }),
              findFirst: findItem,
            },
            materialRequest: { findUnique: vi.fn().mockResolvedValue(related) },
            companyMember: membershipFixture(findMembership),
            matchResult: { findFirst: vi.fn().mockResolvedValue(null) },
            optimizationRun: { create, findFirst: findRun },
            reservation: {
              aggregate: vi
                .fn()
                .mockResolvedValue({ _sum: { quantity: null } }),
            },
          },
        },
      ],
    }).compile();
    token = module.get(JwtService).sign({ sub: id });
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
    await app?.close();
  });

  it('rejects malformed item IDs before querying scope', async () => {
    await request(app.getHttpServer())
      .post('/material-request-items/invalid/optimization-runs')
      .set('Authorization', 'Bearer ' + token)
      .send({ currencyCode: 'SAR' })
      .expect(400);
    expect(create).not.toHaveBeenCalled();
  });

  it('requires JWT authentication', async () => {
    await request(app.getHttpServer())
      .post(path)
      .send({ currencyCode: 'SAR' })
      .expect(401);
    expect(create).not.toHaveBeenCalled();
  });

  it.each([
    ['other-project', scope.companyId, 'optimization.run'],
    [scope.projectId, 'other-company', 'optimization.run'],
    [scope.projectId, scope.companyId, 'unrelated.permission'],
  ])(
    'rejects a mismatched scope or missing permission',
    async (project, company, permission) => {
      findMembership.mockResolvedValue(
        membership(project, company, permission),
      );
      await request(app.getHttpServer())
        .post(path)
        .set('Authorization', 'Bearer ' + token)
        .send({ currencyCode: 'SAR' })
        .expect(403);
      expect(create).not.toHaveBeenCalled();
    },
  );

  it('rejects client-supplied scope and zone-less timestamps', async () => {
    await request(app.getHttpServer())
      .post(path)
      .set('Authorization', 'Bearer ' + token)
      .send({
        currencyCode: 'SAR',
        companyId: 'other',
        deadline: '2026-12-03T09:00:00',
      })
      .expect(400);
    expect(create).not.toHaveBeenCalled();
  });

  it('persists an unverified result with the resolved scope when coordinates are missing', async () => {
    const response = await request(app.getHttpServer())
      .post(path)
      .set('Authorization', 'Bearer ' + token)
      .send({ currencyCode: 'SAR', deadline: '2026-12-03T10:30:00+03:00' })
      .expect(201);
    expect(response.body).toMatchObject({
      runId: 'run-id',
      outcome: 'UNVERIFIED',
      recommendedCategory: null,
      warnings: expect.arrayContaining([{ code: 'DESTINATION_UNVERIFIED' }]),
    });
    expect(findItem).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id, request: scope } }),
    );
    expect(routing.getRoute).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          companyId: scope.companyId,
          requestItemId: id,
        }),
      }),
    );
  });

  it('reauthorizes saved source lines before returning their geometry', async () => {
    findMembership.mockResolvedValue(
      membership(scope.projectId, scope.companyId, 'optimization.read'),
    );
    findRun.mockResolvedValue({
      parameters: { destination: [1, 2] },
      optimizationOptions: [
        {
          sourceLines: [
            {
              sourceType: 'INVENTORY',
              inventoryStock: {
                location: {
                  companyId: scope.companyId,
                  site: {
                    id: 'source',
                    projectId: 'other-project',
                    project: { companyId: scope.companyId },
                  },
                },
              },
            },
          ],
        },
      ],
    });
    await request(app.getHttpServer())
      .get(path + '/' + id)
      .set('Authorization', 'Bearer ' + token)
      .expect(403);
  });

  it('returns a saved run with scoped retrieval and omits skipped source IDs', async () => {
    findMembership.mockResolvedValue(
      membership(scope.projectId, scope.companyId, 'optimization.read'),
    );
    findRun.mockResolvedValue({
      parameters: { warnings: [{ code: 'ROUTING_UNAVAILABLE', id: 'origin' }] },
      optimizationOptions: [],
    });
    const response = await request(app.getHttpServer())
      .get(path + '/' + id)
      .set('Authorization', 'Bearer ' + token)
      .expect(200);
    expect(response.body).toEqual({
      runId: id,
      mapCandidates: [],
      warnings: [{ code: 'ROUTING_UNAVAILABLE' }],
    });
  });

  it.each(['company', 'another-company'])(
    'requires company permission to read a stored supplier route (%s)',
    async (companyId) => {
      findMembership.mockResolvedValue(
        membership(scope.projectId, scope.companyId, 'optimization.read'),
      );
      findRun.mockResolvedValue({
        parameters: { destination: [1, 2] },
        optimizationOptions: [
          {
            sourceLines: [
              {
                sourceType: 'SUPPLIER_OFFER',
                supplierMaterialOffer: { supplier: { companyId } },
              },
            ],
          },
        ],
      });
      await request(app.getHttpServer())
        .get(path + '/' + id)
        .set('Authorization', 'Bearer ' + token)
        .expect(403);
    },
  );

  it('rejects invalid JWTs and valid JWTs for inactive users', async () => {
    await request(app.getHttpServer())
      .post(path)
      .set('Authorization', 'Bearer invalid')
      .send({ currencyCode: 'SAR' })
      .expect(401);
    findUser.mockResolvedValue({ id, status: 'INACTIVE' });
    await request(app.getHttpServer())
      .post(path)
      .set('Authorization', 'Bearer ' + token)
      .send({ currencyCode: 'SAR' })
      .expect(401);
    expect(create).not.toHaveBeenCalled();
  });

  it('requires the read permission before looking up a saved run', async () => {
    await request(app.getHttpServer())
      .get(path + '/' + id)
      .set('Authorization', 'Bearer ' + token)
      .expect(403);
    expect(findRun).not.toHaveBeenCalled();
  });

  it.each([
    { currencyCode: 'SAR', deadline: null },
    { currencyCode: "SAR' OR 1=1" },
    { currencyCode: 'SAR', deadline: { gt: '2030-01-01' } },
  ])(
    'rejects malformed input before reading or writing optimization data',
    async (body) => {
      await request(app.getHttpServer())
        .post(path)
        .set('Authorization', 'Bearer ' + token)
        .send(body)
        .expect(400);
      expect(findItem).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    },
  );
});
