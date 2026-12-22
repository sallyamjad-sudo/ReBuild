import { membershipFixture } from './membership-fixture.js';
import { randomBytes } from 'node:crypto';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const project = '550e8400-e29b-41d4-a716-446655440001';
const otherProject = '550e8400-e29b-41d4-a716-446655440002';
const foreignProject = '550e8400-e29b-41d4-a716-446655440003';
const path = (id = project, route = 'materials') =>
  '/projects/' + id + '/analytics/' + route;

describe('Feature 9 HTTP analytics', () => {
  let app: INestApplication;
  let token: string;
  let active: boolean;
  let permission: boolean;
  const findMany = vi.fn().mockResolvedValue([]);
  const tx = {
    materialRequestItem: { findMany },
    materialDemand: { findMany },
    inventoryStock: { findMany },
    surplusAssessment: { findMany },
    purchaseOrderItem: { findMany },
    purchaseReceiptLine: { findMany },
    stockMovement: { findMany },
    materialRecovery: { findMany },
    wasteRecord: { findMany },
    optimizationOption: { groupBy: findMany },
  };
  const prisma = {
    user: {
      findUnique: async () => ({
        id: 'user',
        status: active ? 'ACTIVE' : 'INACTIVE',
      }),
    },
    project: {
      findUnique: async ({ where }: { where: { id: string } }) => ({
        companyId: where.id === foreignProject ? 'foreign' : 'company',
      }),
    },
    companyMember: membershipFixture(async ({
        where,
      }: {
        where: { companyId_userId: { companyId: string } };
      }) =>
        where.companyId_userId.companyId !== 'company'
          ? null
          : {
              status: 'ACTIVE',
              company: { status: 'ACTIVE' },
              roleAssignments: [
                {
                  scopeType: 'PROJECT',
                  projectId: project,
                  role: {
                    isActive: true,
                    companyId: 'company',
                    rolePermissions: [
                      {
                        permission: {
                          code: 'analytics.read',
                          isActive: permission,
                        },
                      },
                    ],
                  },
                },
              ],
            }),
    $transaction: vi.fn((work: (db: typeof tx) => unknown) => work(tx)),
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    active = true;
    permission = true;
    vi.stubEnv('JWT_SECRET', randomBytes(32).toString('hex'));
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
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

  it('requires valid JWT and an active user before analytics reads', async () => {
    const get = () => request(app.getHttpServer()).get(path());
    await get().expect(401);
    await get().auth('invalid', { type: 'bearer' }).expect(401);
    active = false;
    await get().auth(token, { type: 'bearer' }).expect(401);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('enforces project and company boundaries and requires analytics.read', async () => {
    const get = (id: string) =>
      request(app.getHttpServer())
        .get(path(id))
        .auth(token, { type: 'bearer' });
    await get(otherProject).expect(403);
    await get(foreignProject).expect(403);
    permission = false;
    await get(project).expect(403);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('validates IDs, dates and filters without accepting company scope input', async () => {
    const get = (suffix: string, id = project) =>
      request(app.getHttpServer())
        .get(path(id) + suffix)
        .auth(token, { type: 'bearer' });
    await get('', 'invalid').expect(400);
    await get('?materialId=invalid').expect(400);
    await get('?companyId=foreign').expect(400);
    await get('?from=2026-02-30').expect(400);
    await get('?from=2026-11-02&to=2026-11-01').expect(400);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('serves all three read-only views with explicit evidence gaps', async () => {
    for (const route of ['overview', 'materials', 'sustainability']) {
      const { body } = await request(app.getHttpServer())
        .get(path(project, route))
        .query({
          from: '2026-11-01',
          to: '2026-11-02',
          materialId: otherProject,
        })
        .auth(token, { type: 'bearer' })
        .expect(200);
      expect(body).toMatchObject({
        projectId: project,
        materialId: otherProject,
        period: {
          start: '2026-11-01T00:00:00.000Z',
          end: '2026-11-02T00:00:00.000Z',
          endExclusive: true,
        },
      });
      if (route === 'sustainability') {
        expect(body.carbonSavings.status).toBe('NOT_MEASURABLE');
      } else {
        expect(body.requested.status).toBe('INSUFFICIENT_DATA');
      }
    }
  });
});
