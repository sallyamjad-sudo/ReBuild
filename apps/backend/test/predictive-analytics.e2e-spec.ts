import { membershipFixture } from './membership-fixture.js';
import { randomBytes } from 'node:crypto';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const projectId = '650e8400-e29b-41d4-a716-446655440001';
const otherProject = '650e8400-e29b-41d4-a716-446655440002';
const foreignProject = '650e8400-e29b-41d4-a716-446655440003';
const path = (id = projectId, route = 'forecast') =>
  '/projects/' + id + '/predictive-analytics/' + route;

describe('Feature 10 HTTP', () => {
  let app: INestApplication;
  let token: string;
  let active: boolean;
  let permission: boolean;
  const history = vi.fn().mockResolvedValue([]);
  const quotes = vi.fn().mockResolvedValue([]);
  const tx = {
    materialRequestItem: { findMany: history },
    stockMovement: { findMany: history },
    inventoryStock: { findMany: history },
    supplierQuotation: { findMany: quotes },
  };
  const client = {
    user: {
      findUnique: async () => ({
        id: 'user',
        status: active ? 'ACTIVE' : 'INACTIVE',
      }),
    },
    project: {
      findUnique: async ({ where }: { where: { id: string } }) => ({
        companyId: where.id === foreignProject ? 'other-company' : 'company',
      }),
    },
    companyMember: membershipFixture(async ({
        where,
      }: {
        where: { companyId_userId: { companyId: string } };
      }) =>
        where.companyId_userId.companyId === 'company'
          ? {
              status: 'ACTIVE',
              company: { status: 'ACTIVE' },
              roleAssignments: [
                {
                  scopeType: 'PROJECT',
                  projectId,
                  role: {
                    isActive: true,
                    companyId: 'company',
                    rolePermissions: [
                      {
                        permission: {
                          code: 'predictive-analytics.read',
                          isActive: permission,
                        },
                      },
                    ],
                  },
                },
              ],
            }
          : null),
    $transaction: async (read: (db: typeof tx) => unknown) => read(tx),
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    active = true;
    permission = true;
    vi.stubEnv('JWT_SECRET', randomBytes(32).toString('hex'));
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(client)
      .compile();
    token = mod.get(JwtService).sign({ sub: 'user' });
    app = mod.createNestApplication();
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

  it('requires JWT and an active user before reading predictive evidence', async () => {
    await request(app.getHttpServer()).get(path()).expect(401);
    await request(app.getHttpServer())
      .get(path())
      .auth('invalid', { type: 'bearer' })
      .expect(401);
    active = false;
    await request(app.getHttpServer())
      .get(path())
      .auth(token, { type: 'bearer' })
      .expect(401);
    expect(history).not.toHaveBeenCalled();
  });

  it('denies cross-project and cross-company requests and missing permission', async () => {
    const get = (id: string) =>
      request(app.getHttpServer())
        .get(path(id))
        .auth(token, { type: 'bearer' });
    await get(otherProject).expect(403);
    await get(foreignProject).expect(403);
    permission = false;
    await get(projectId).expect(403);
    expect(history).not.toHaveBeenCalled();
    expect(quotes).not.toHaveBeenCalled();
  });

  it('validates scope IDs, date filters and the forecast horizon boundaries', async () => {
    const get = (url: string) =>
      request(app.getHttpServer()).get(url).auth(token, { type: 'bearer' });
    for (const suffix of [
      '?horizonDays=0',
      '?horizonDays=91',
      '?historyWeeks=3',
      '?historyWeeks=27',
      '?companyId=other',
      '?materialId=bad',
    ]) {
      await get(path() + suffix).expect(400);
    }
    await get(path('bad')).expect(400);
    await get(path(projectId, 'anomalies') + '?to=2026-02-30').expect(400);
    expect(history).not.toHaveBeenCalled();
    for (const days of [1, 90]) {
      const { body } = await get(path() + '?horizonDays=' + days).expect(200);
      expect(body).toMatchObject({
        horizonDays: days,
        status: 'INSUFFICIENT_DATA',
        materials: [],
      });
    }
  });

  it('reports insufficient history without exposing company quote records to project-only roles', async () => {
    const { body } = await request(app.getHttpServer())
      .get(path(projectId, 'anomalies'))
      .auth(token, { type: 'bearer' })
      .expect(200);
    expect(body).toMatchObject({
      anomalies: [],
      historicalActivity: { status: 'INSUFFICIENT_DATA' },
      currentQuotationPrices: { status: 'COMPANY_PERMISSION_REQUIRED' },
    });
    expect(quotes).not.toHaveBeenCalled();
  });
});
