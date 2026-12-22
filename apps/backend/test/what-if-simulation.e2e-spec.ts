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
import { WhatIfSimulationController } from '../src/what-if-simulation/what-if-simulation.controller.js';
import { TransferPurchaseOptimizationService } from '../src/transfer-purchase-optimization/transfer-purchase-optimization.service.js';

const id = '550e8400-e29b-41d4-a716-446655440001';
const path = '/material-request-items/' + id + '/what-if-simulations';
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

describe('What-if simulator HTTP', () => {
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
      controllers: [WhatIfSimulationController],
      providers: [
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        AuthorizationScopeService,
        AuthorizationService,
        TransferPurchaseOptimizationService,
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
            optimizationRun: { create },
            $transaction(callback: (db: object) => Promise<unknown>) {
              return callback(this);
            },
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

  const body = {
    currencyCode: 'SAR',
    scenarios: [{ name: 'baseline check', overrides: {} }],
  };

  it.each([undefined, 'invalid'])(
    'requires a valid JWT (%s)',
    async (badToken) => {
      const call = request(app.getHttpServer()).post(path);
      if (badToken) call.set('Authorization', 'Bearer ' + badToken);
      await call.send(body).expect(401);
      expect(findItem).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['other-project', scope.companyId, 'optimization.run'],
    [scope.projectId, 'other-company', 'optimization.run'],
    [scope.projectId, scope.companyId, 'optimization.read'],
  ])(
    'rejects incompatible company, project or permission',
    async (project, company, permission) => {
      findMembership.mockResolvedValue(
        membership(project, company, permission),
      );
      await request(app.getHttpServer())
        .post(path)
        .set('Authorization', 'Bearer ' + token)
        .send(body)
        .expect(403);
      expect(findItem).not.toHaveBeenCalled();
    },
  );

  it.each([
    { requiredQuantity: '1.0001' },
    { requiredQuantity: '-1' },
    { deadline: null },
    { deadline: '2030-01-01T12:00:00' },
    { sources: [{ sourceId: 'not-a-uuid' }] },
    { sources: [{ sourceId: id, coordinates: [46, 24] }] },
    { companyId: id },
  ])(
    'rejects malformed, client-scoped, or unsupported overrides (%j)',
    async (overrides) => {
      await request(app.getHttpServer())
        .post(path)
        .set('Authorization', 'Bearer ' + token)
        .send({ ...body, scenarios: [{ name: 'invalid', overrides }] })
        .expect(400);
      expect(findItem).not.toHaveBeenCalled();
    },
  );

  it('returns the read-only comparison for an authorized request', async () => {
    const result = await request(app.getHttpServer())
      .post(path)
      .set('Authorization', 'Bearer ' + token)
      .send(body)
      .expect(201);
    expect(result.body.baseline).toMatchObject({
      requiredQuantity: '2',
      mapCandidates: [],
    });
    expect(result.body.scenarios[0].result).toEqual(result.body.baseline);
    expect(result.body.scenarios[0].comparison.cost).toMatchObject({
      comparable: false,
      absolute: null,
    });
    expect(findItem).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id, request: scope } }),
    );
    expect(routing.getRoute).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects a syntactically valid but unavailable source', async () => {
    await request(app.getHttpServer())
      .post(path)
      .set('Authorization', 'Bearer ' + token)
      .send({
        ...body,
        scenarios: [
          {
            name: 'unavailable',
            overrides: { sources: [{ sourceId: id, exclude: true }] },
          },
        ],
      })
      .expect(400);
    expect(create).not.toHaveBeenCalled();
  });
});
