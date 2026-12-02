import { randomUUID } from 'node:crypto';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { permissions as p } from '../src/projects/project-permissions.js';

const dbSuite =
  process.env.RUN_DB_INTEGRATION === '1' ? describe : describe.skip;

dbSuite('Projects HTTP lifecycle (dedicated PostgreSQL)', () => {
  let app: INestApplication<App> | undefined;
  let db: PrismaService;
  let verified = false;
  const suffix = randomUUID().slice(0, 8);
  const companyA = randomUUID();
  const companyB = randomUUID();
  const admin = randomUUID();
  const visitor = randomUUID();
  const scoped = randomUUID();
  const scopedMembership = randomUUID();
  const siteReader = randomUUID();
  const otherProject = randomUUID();
  const foreignProject = randomUUID();
  const concurrentProject = randomUUID();
  const otherSite = randomUUID();
  const concurrentSite = randomUUID();
  const memberRole = randomUUID();
  const systemRole = randomUUID();
  const seededPermissions: string[] = [];
  const users = [admin, visitor, scoped, siteReader];
  const companies = [companyA, companyB];
  const tokens = new Map<string, string>();
  const projectId = randomUUID();
  const api = () => request(app!.getHttpServer());
  const bearer = (user: string = admin) => `Bearer ${tokens.get(user)}`;
  let permissionIds: Record<string, string>;

  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL ?? '');
    if (
      url.pathname !== '/rebuild_test_db' ||
      !['localhost', '127.0.0.1'].includes(url.hostname) ||
      url.port !== '15433'
    ) {
      throw new Error(
        'Projects integration requires localhost:15433/rebuild_test_db',
      );
    }
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    db = app.get(PrismaService);
    const [connection] = await db.$queryRaw<
      Array<{ database_name: string }>
    >`SELECT current_database() AS database_name`;
    if (connection?.database_name !== 'rebuild_test_db')
      throw new Error('Unexpected database');
    verified = true;
    await db.company.createMany({
      data: companies.map((id) => ({
        id,
        name: `Project test ${suffix} ${id.slice(0, 4)}`,
        status: 'ACTIVE',
      })),
    });
    await db.user.createMany({
      data: users.map((id) => ({
        id,
        email: `${id}@example.invalid`,
        firstName: 'Test',
        lastName: suffix,
        passwordHash: 'fixture-only',
        status: 'ACTIVE',
      })),
    });
    const membership = new Map(
      users.map((id) => [id, id === scoped ? scopedMembership : randomUUID()]),
    );
    await db.companyMember.createMany({
      data: users.map((userId) => ({
        id: membership.get(userId),
        userId,
        companyId: companyA,
        status: 'ACTIVE',
      })),
    });
    const jwt = app.get(JwtService);
    for (const id of users) tokens.set(id, await jwt.signAsync({ sub: id }));
    const codes = [
      ...Object.values(p),
      'material_requests.create',
      'material_requests.cancel',
      'companies.read',
      'companies.update',
      'inventory_location.create',
      'inventory_location.update',
    ];
    permissionIds = Object.fromEntries(
      (
        await Promise.all(
          codes.map(async (code) => {
            const existing = await db.permission.findUnique({
              where: { code },
              select: { id: true, isActive: true },
            });
            if (existing) {
              if (!existing.isActive)
                throw new Error(
                  `The dedicated test database has disabled permission ${code}`,
                );
              return [code, existing.id];
            }
            const permission = await db.permission.create({
              data: {
                code,
                action: code.split('.').slice(1).join('.'),
                resource: code.split('.')[0],
                isActive: true,
              },
            });
            seededPermissions.push(permission.id);
            return [code, permission.id];
          }),
        )
      ).map(([code, id]) => [code, id]),
    );
    const managerRole = await makeRole('manager', codes);
    await makeRole('member', [p.read, p.teamRead], memberRole);
    await makeRole('protected', [p.read], systemRole, true);
    const siteRole = await makeRole('site', [p.read, p.sitesRead]);
    await db.roleAssignment.create({
      data: {
        roleId: managerRole,
        companyMemberId: membership.get(admin)!,
        scopeType: 'COMPANY',
        assignedAt: new Date(),
        assignedById: admin,
      },
    });
    await db.project.createMany({
      data: [
        {
          id: projectId,
          companyId: companyA,
          code: `${suffix}-main`,
          name: 'Main test project',
          status: 'PLANNING',
        },
        {
          id: otherProject,
          companyId: companyA,
          code: `${suffix}-other`,
          name: 'Other project',
          status: 'PLANNING',
        },
        {
          id: foreignProject,
          companyId: companyB,
          code: `${suffix}-foreign`,
          name: 'Foreign project',
          status: 'PLANNING',
        },
        {
          id: concurrentProject,
          companyId: companyA,
          code: `${suffix}-race`,
          name: 'Concurrent project',
          status: 'ACTIVE',
        },
      ],
    });
    await db.site.createMany({
      data: [
        {
          id: otherSite,
          projectId: otherProject,
          name: 'Other site',
          status: 'ACTIVE',
        },
        {
          id: concurrentSite,
          projectId: concurrentProject,
          name: 'Concurrent site',
          status: 'ACTIVE',
        },
      ],
    });
    await db.roleAssignment.create({
      data: {
        roleId: siteRole,
        companyMemberId: membership.get(siteReader)!,
        scopeType: 'SITE',
        siteId: otherSite,
        assignedAt: new Date(),
        assignedById: admin,
      },
    });
  }, 30000);

  async function makeRole(
    name: string,
    codes: string[],
    id?: string,
    isSystemRole = false,
  ) {
    const role = await db.role.create({
      data: {
        id,
        name,
        companyId: companyA,
        code: `${suffix}-${name}`,
        isSystemRole,
      },
    });
    await db.rolePermission.createMany({
      data: codes.map((code) => ({
        roleId: role.id,
        permissionId: permissionIds[code],
      })),
    });
    return role.id;
  }

  afterAll(async () => {
    try {
      if (!verified) return;
      // All transactions below are limited to the randomized fixtures in this suite.
      await db.$transaction(async (tx) => {
        await tx.auditLog.deleteMany({
          where: { companyId: { in: companies } },
        });
        await tx.materialRequest.deleteMany({
          where: { companyId: { in: companies } },
        });
        await tx.roleAssignment.deleteMany({
          where: { companyMember: { companyId: companyA } },
        });
        await tx.rolePermission.deleteMany({
          where: { role: { companyId: companyA } },
        });
        await tx.role.deleteMany({ where: { companyId: companyA } });
        await tx.companyMember.deleteMany({ where: { companyId: companyA } });
        await tx.approvalRequest.deleteMany({
          where: { workflow: { companyId: { in: companies } } },
        });
        await tx.approvalWorkflow.deleteMany({
          where: { companyId: { in: companies } },
        });
        await tx.purchaseRequest.deleteMany({
          where: { companyId: { in: companies } },
        });
        await tx.inventoryLocation.deleteMany({
          where: { companyId: { in: companies } },
        });
        await tx.warehouse.deleteMany({
          where: { companyId: { in: companies } },
        });
        await tx.site.deleteMany({
          where: { project: { companyId: { in: companies } } },
        });
        await tx.project.deleteMany({
          where: { companyId: { in: companies } },
        });
        await tx.user.deleteMany({ where: { id: { in: users } } });
        await tx.company.deleteMany({ where: { id: { in: companies } } });
        await tx.permission.deleteMany({
          where: {
            id: { in: seededPermissions },
            rolePermissions: { none: {} },
          },
        });
      });
    } finally {
      await app?.close();
    }
  }, 30000);

  it('authenticates, denies unauthorized creation, creates in planning, and rejects status patching', async () => {
    const body = {
      companyId: companyA,
      code: `${suffix}-new`,
      name: 'Project HTTP test',
    };
    await api().get('/projects').expect(401);
    await api()
      .post('/projects')
      .set('Authorization', bearer(visitor))
      .send(body)
      .expect(403);
    await api()
      .post('/projects')
      .set('Authorization', bearer())
      .send({ ...body, companyId: companyB })
      .expect(403);
    const result = await api()
      .post('/projects')
      .set('Authorization', bearer())
      .send(body)
      .expect(201);
    const createdId = result.body.id;
    expect(result.body.status).toBe('PLANNING');
    await api()
      .post('/projects')
      .set('Authorization', bearer())
      .send(body)
      .expect(409);
    await api()
      .patch(`/projects/${createdId}`)
      .set('Authorization', bearer())
      .send({ status: 'ACTIVE' })
      .expect(400);
    await api()
      .get('/projects/invalid')
      .set('Authorization', bearer())
      .expect(400);
  });

  it('limits project IDs, site results, and counts to the caller scope', async () => {
    const onlyA = await api()
      .get('/projects')
      .set('Authorization', bearer())
      .expect(200);
    expect(onlyA.body.total).toBe(
      await db.project.count({
        where: { companyId: companyA, status: { not: 'ARCHIVED' } },
      }),
    );
    expect(
      onlyA.body.items.map((item: { id: string }) => item.id),
    ).not.toContain(foreignProject);
    await api()
      .get(`/projects/${foreignProject}`)
      .set('Authorization', bearer())
      .expect(403);
    const siteOnly = await api()
      .get('/projects')
      .set('Authorization', bearer(siteReader))
      .expect(200);
    expect(siteOnly.body.total).toBe(0);
    const noSites = await api()
      .get('/sites')
      .set('Authorization', bearer(visitor))
      .expect(200);
    expect(noSites.body.total).toBe(0);
    const noWarehouses = await api()
      .get('/warehouses')
      .set('Authorization', bearer(siteReader))
      .expect(200);
    expect(noWarehouses.body.total).toBe(0);
    const compared = await api()
      .get(`/projects/compare?ids=${projectId},${foreignProject}`)
      .set('Authorization', bearer())
      .expect(200);
    expect(compared.body).toEqual([
      expect.objectContaining({
        id: projectId,
        operations: { requests: 0, allocations: 0 },
      }),
    ]);
    const deniedComparison = await api()
      .get(`/projects/compare?ids=${projectId},${otherProject}`)
      .set('Authorization', bearer(siteReader))
      .expect(200);
    expect(deniedComparison.body).toEqual([]);
    const locations = await api()
      .get('/sites')
      .set('Authorization', bearer(siteReader))
      .expect(200);
    expect(locations.body.items.map((item: { id: string }) => item.id)).toEqual(
      [otherSite],
    );
    await api()
      .get(`/projects/${otherProject}`)
      .set('Authorization', bearer(siteReader))
      .expect(403);
  });

  it('delegates a limited project role, rejects system roles, and revokes it', async () => {
    const path = `/projects/${projectId}/team`;
    const body = { companyMemberId: scopedMembership, roleId: memberRole };
    const name = { q: `test  ${suffix.toUpperCase()}` };
    const list = (user: string, params: Record<string, string>) =>
      api().get(path).set('Authorization', bearer(user)).query(params);
    const options = await api()
      .get(`${path}/options`)
      .set('Authorization', bearer())
      .query(name)
      .expect(200);
    expect(options.body.members).toContainEqual(
      expect.objectContaining({ id: scopedMembership }),
    );
    await api()
      .post(path)
      .set('Authorization', bearer())
      .send({ ...body, roleId: systemRole })
      .expect(403);
    await api()
      .post(path)
      .set('Authorization', bearer())
      .send({ ...body, siteId: otherSite })
      .expect(400);
    const assignment = await api()
      .post(path)
      .set('Authorization', bearer())
      .send(body)
      .expect(201);
    const activeList = await list(scoped, name).expect(200);
    expect(activeList.body.items).toContainEqual(
      expect.objectContaining({
        id: assignment.body.id,
        isActive: true,
        current: true,
      }),
    );
    await list(scoped, { ...name, includeInactive: 'true' }).expect(403);
    const workspace = await api()
      .get(`/projects/${projectId}`)
      .set('Authorization', bearer())
      .expect(200);
    expect(workspace.body.overview).toMatchObject({ team: 1, teamMembers: 1 });
    await api()
      .get(`/projects/${projectId}`)
      .set('Authorization', bearer(scoped))
      .expect(200);
    await api()
      .get(`/projects/${otherProject}`)
      .set('Authorization', bearer(scoped))
      .expect(403);
    await api()
      .post(path)
      .set('Authorization', bearer())
      .send(body)
      .expect(409);
    await api()
      .delete(`${path}/${assignment.body.id}`)
      .set('Authorization', bearer())
      .expect(200);
    const current = await list(admin, name).expect(200);
    expect(current.body).toMatchObject({ items: [], total: 0 });
    const explicitCurrent = await list(admin, {
      ...name,
      includeInactive: 'false',
    }).expect(200);
    expect(explicitCurrent.body).toEqual(current.body);
    const history = await list(admin, {
      ...name,
      includeInactive: 'true',
      pageSize: '1',
    }).expect(200);
    expect(history.body).toMatchObject({
      items: [
        {
          id: assignment.body.id,
          isActive: false,
          current: false,
          role: { id: memberRole },
          companyMember: { id: scopedMembership },
        },
      ],
      total: 1,
      pageSize: 1,
    });
    await api()
      .get(`/projects/${projectId}`)
      .set('Authorization', bearer(scoped))
      .expect(403);
  });

  it('scopes Companies CRUD and requires both permissions for status changes', async () => {
    const list = await api()
      .get('/companies')
      .set('Authorization', bearer())
      .expect(200);
    expect(list.body.map((item: { id: string }) => item.id)).toEqual([
      companyA,
    ]);
    await api()
      .get(`/companies/${companyB}`)
      .set('Authorization', bearer())
      .expect(403);
    await api()
      .patch(`/companies/${companyB}`)
      .set('Authorization', bearer())
      .send({ name: 'Unauthorized' })
      .expect(403);
    await api()
      .patch(`/companies/${companyA}`)
      .set('Authorization', bearer())
      .send({ status: 'SUSPENDED' })
      .expect(403);
    await api()
      .post('/companies')
      .set('Authorization', bearer())
      .send({ name: 'Unauthorized company' })
      .expect(403);
    await api()
      .delete(`/companies/${companyA}`)
      .set('Authorization', bearer())
      .expect(403);
    expect(
      (await db.company.findUniqueOrThrow({ where: { id: companyA } })).status,
    ).toBe('ACTIVE');
    await db.company.update({
      where: { id: companyA },
      data: { status: 'SUSPENDED' },
    });
    try {
      await api()
        .get(`/companies/${companyA}`)
        .set('Authorization', bearer())
        .expect(403);
      const projects = await api()
        .get('/projects')
        .set('Authorization', bearer())
        .expect(200);
      expect(projects.body.total).toBe(0);
    } finally {
      await db.company.update({
        where: { id: companyA },
        data: { status: 'ACTIVE' },
      });
    }
  });

  it('rejects authority or duration escalation and revokes disabled roles after a concurrent duplicate attempt', async () => {
    const member = await db.companyMember.findUniqueOrThrow({
      where: { companyId_userId: { companyId: companyA, userId: visitor } },
    });
    const expiresAt = new Date(Date.now() + 3 * 86_400_000);
    const limitedRole = await makeRole('limited-manager', [
      p.teamManage,
      p.teamRead,
      p.sitesRead,
    ]);
    const updateRole = await makeRole('cannot-delegate', [p.update]);
    const siteOnlyRole = await makeRole('site-only', [p.sitesRead]);
    await db.roleAssignment.create({
      data: {
        companyMemberId: member.id,
        roleId: limitedRole,
        scopeType: 'COMPANY',
        expiresAt,
        assignedById: admin,
        assignedAt: new Date(),
      },
    });
    const siteId = otherSite;
    const path = `/projects/${otherProject}/team`;
    const body = {
      companyMemberId: scopedMembership,
      siteId,
      roleId: siteOnlyRole,
    };
    const assign = (asUser: string, values: Record<string, unknown>) =>
      api().post(path).set('Authorization', bearer(asUser)).send(values);
    await assign(visitor, {
      ...body,
      roleId: updateRole,
      siteId: undefined,
      expiresOn: new Date(Date.now() + 2 * 86_400_000)
        .toISOString()
        .slice(0, 10),
    }).expect(403);
    await assign(visitor, body).expect(403);
    const outsideAuthority = new Date(Date.now() + 5 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    await assign(visitor, { ...body, expiresOn: outsideAuthority }).expect(403);
    await db.site.update({
      where: { id: siteId },
      data: { status: 'INACTIVE' },
    });
    await assign(admin, body).expect(400);
    await db.site.update({ where: { id: siteId }, data: { status: 'ACTIVE' } });
    const concurrent = await Promise.all([
      assign(admin, body),
      assign(admin, body),
    ]);
    expect(
      concurrent.map(({ status }) => status).sort((a, b) => a - b),
    ).toEqual([201, 409]);
    const match = concurrent.find(({ status }) => status === 201)!;
    await db.role.update({
      where: { id: siteOnlyRole },
      data: { isActive: false },
    });
    const inactive = await api()
      .get(`${path}?includeInactive=true`)
      .set('Authorization', bearer())
      .expect(200);
    expect(inactive.body.items).toContainEqual(
      expect.objectContaining({
        id: match.body.id,
        isActive: true,
        current: false,
      }),
    );
    await db.site.update({
      where: { id: siteId },
      data: { status: 'INACTIVE' },
    });
    await api()
      .delete(`${path}/${match.body.id}`)
      .set('Authorization', bearer())
      .expect(200);
    await db.site.update({ where: { id: siteId }, data: { status: 'ACTIVE' } });
  });

  it('validates and persists map coordinates through scoped site and warehouse APIs', async () => {
    const sitePath = `/sites/${otherSite}`;
    const patch = (values: Record<string, unknown>) =>
      api().patch(sitePath).set('Authorization', bearer()).send(values);
    const initial = await api()
      .get(sitePath)
      .set('Authorization', bearer())
      .expect(200);
    expect(initial.body).toMatchObject({ latitude: null, longitude: null });
    await patch({ latitude: 32 }).expect(400);
    await patch({ latitude: '-90.000001', longitude: 0 }).expect(400);
    await patch({ latitude: '1.0000001', longitude: 0 }).expect(400);
    await patch({ latitude: '32.123456', longitude: '35.654321' }).expect(200);
    const siteScoped = await api()
      .get(sitePath)
      .set('Authorization', bearer(siteReader))
      .expect(200);
    expect(siteScoped.body).toMatchObject({
      latitude: '32.123456',
      longitude: '35.654321',
      canManage: false,
    });
    await expect(
      db.site.update({ where: { id: otherSite }, data: { longitude: null } }),
    ).rejects.toThrow();
    const warehouse = await api()
      .post('/warehouses')
      .set('Authorization', bearer())
      .send({
        companyId: companyA,
        warehouseType: 'CENTRAL',
        name: 'Coordinate warehouse',
        latitude: 90,
        longitude: -180,
      })
      .expect(201);
    const central = await api()
      .get('/warehouses?type=CENTRAL')
      .set('Authorization', bearer())
      .expect(200);
    expect(central.body.items).toContainEqual(
      expect.objectContaining({
        id: warehouse.body.id,
        latitude: '90',
        longitude: '-180',
      }),
    );
    await api()
      .get(`/warehouses/${warehouse.body.id}`)
      .set('Authorization', bearer(siteReader))
      .expect(403);
    await api()
      .patch(sitePath)
      .set('Authorization', bearer())
      .send({ latitude: null, longitude: null })
      .expect(200);
    const activity = await api()
      .get(`/projects/${otherProject}/activity?action=SITE_UPDATED`)
      .set('Authorization', bearer())
      .expect(200);
    expect(activity.body.items[0].previousValues).toMatchObject({
      latitude: '32.123456',
      projectId: otherProject,
      contextProjectId: otherProject,
    });
  });

  it('deactivates inventory with its site and blocks reactivation until the site is active', async () => {
    const location = await api()
      .post('/inventory-locations')
      .set('Authorization', bearer())
      .send({ companyId: companyA, siteId: otherSite })
      .expect(201);
    const site = `/sites/${otherSite}`;
    const inventory = `/inventory-locations/${location.body.id}`;
    await api()
      .patch(site)
      .set('Authorization', bearer())
      .send({ status: 'INACTIVE' })
      .expect(200);
    expect(
      (
        await db.inventoryLocation.findUniqueOrThrow({
          where: { id: location.body.id },
        })
      ).isActive,
    ).toBe(false);
    await api()
      .patch(inventory)
      .set('Authorization', bearer())
      .send({ isActive: true })
      .expect(409);
    await api()
      .patch(site)
      .set('Authorization', bearer())
      .send({ status: 'ACTIVE' })
      .expect(200);
    await api()
      .patch(inventory)
      .set('Authorization', bearer())
      .send({ isActive: true })
      .expect(200);
  });

  it('counts pending approvals for known project operations', async () => {
    const procurement = await db.purchaseRequest.create({
      data: {
        projectId: concurrentProject,
        companyId: companyA,
        requestedById: admin,
        status: 'APPROVED',
      },
    });
    const workflow = await db.approvalWorkflow.create({
      data: {
        companyId: companyA,
        name: 'Fixture procurement',
        operationType: 'PROCUREMENT',
      },
    });
    const approval = await db.approvalRequest.create({
      data: {
        operationId: procurement.id,
        operationType: 'PROCUREMENT',
        workflowId: workflow.id,
        requestedById: admin,
        requestedAt: new Date(),
        status: 'PENDING',
      },
    });
    const result = await api()
      .get(`/projects/${concurrentProject}/closure`)
      .set('Authorization', bearer())
      .expect(200);
    expect(result.body.checks).toContainEqual(
      expect.objectContaining({ id: 'approvals', count: 1, status: 'BLOCKED' }),
    );
    await db.approvalRequest.update({
      where: { id: approval.id },
      data: { status: 'CANCELLED' },
    });
    await db.purchaseRequest.update({
      where: { id: procurement.id },
      data: { status: 'CANCELLED' },
    });
  });

  it('requires archive authority and makes a cancelled project and warehouse immutable', async () => {
    const pending = await db.project.create({
      data: {
        companyId: companyA,
        code: `${suffix}-cancelled`,
        name: 'Cancelled fixture',
        status: 'PLANNING',
      },
    });
    const warehouse = await db.warehouse.create({
      data: {
        companyId: companyA,
        projectId: pending.id,
        name: 'Cancelled store',
        warehouseType: 'PROJECT',
      },
    });
    const member = await db.companyMember.findUniqueOrThrow({
      where: { companyId_userId: { companyId: companyA, userId: visitor } },
    });
    const role = await makeRole('transitions-only', [p.transition]);
    await db.roleAssignment.create({
      data: {
        companyMemberId: member.id,
        roleId: role,
        scopeType: 'PROJECT',
        projectId: pending.id,
        assignedById: admin,
        assignedAt: new Date(),
      },
    });
    const path = `/projects/${pending.id}`;
    await api()
      .post(`${path}/transitions`)
      .set('Authorization', bearer(visitor))
      .send({
        status: 'CANCELLED',
        reason: 'The contract was cancelled',
        externalObligationsAcknowledged: true,
      })
      .expect(201);
    await api()
      .post(`${path}/archive`)
      .set('Authorization', bearer(visitor))
      .send({ externalObligationsAcknowledged: true })
      .expect(403);
    await api()
      .patch(path)
      .set('Authorization', bearer())
      .send({ name: 'Changed after cancellation' })
      .expect(409);
    await api()
      .patch(`/warehouses/${warehouse.id}`)
      .set('Authorization', bearer())
      .send({ name: 'Changed store' })
      .expect(409);
  });

  it('detects a foreign inventory relationship and serializes closure against new requests', async () => {
    const project = await db.project.create({
      data: {
        companyId: companyA,
        code: `${suffix}-obligation-race`,
        name: 'Obligation race',
        status: 'ACTIVE',
      },
    });
    const site = await db.site.create({
      data: { projectId: project.id, name: 'Race site', status: 'ACTIVE' },
    });
    const malformed = await db.inventoryLocation.create({
      data: { companyId: companyB, siteId: site.id },
    });
    const path = `/projects/${project.id}`;
    const readiness = await api()
      .get(`${path}/closure`)
      .set('Authorization', bearer())
      .expect(200);
    expect(readiness.body.checks).toContainEqual(
      expect.objectContaining({
        id: 'inventoryIntegrity',
        count: 1,
        status: 'BLOCKED',
      }),
    );
    await db.inventoryLocation.update({
      where: { id: malformed.id },
      data: { companyId: companyA },
    });
    const [requestResult, transition] = await Promise.all([
      api()
        .post('/material-requests')
        .set('Authorization', bearer())
        .send({ projectId: project.id, siteId: site.id, companyId: companyA }),
      api()
        .post(`${path}/transitions`)
        .set('Authorization', bearer())
        .send({ status: 'COMPLETED', externalObligationsAcknowledged: true }),
    ]);
    expect(
      [requestResult.status, transition.status].sort((a, b) => a - b),
    ).toEqual([201, 409]);
    const final = await db.project.findUniqueOrThrow({
      where: { id: project.id },
    });
    expect(final.status).toBe(
      transition.status === 201 ? 'COMPLETED' : 'ACTIVE',
    );
    expect(
      await db.materialRequest.count({ where: { projectId: project.id } }),
    ).toBe(transition.status === 201 ? 0 : 1);
  });

  it('denies inactive memberships and roles and expired grants on real rows', async () => {
    const scope = {
      companyMemberId: scopedMembership,
      roleId: memberRole,
      scopeType: 'PROJECT' as const,
      projectId,
      assignedAt: new Date(),
      assignedById: admin,
    };
    const assignment = await db.roleAssignment.create({
      data: { ...scope, expiresAt: new Date(Date.now() - 1000) },
    });
    const detail = () =>
      api().get(`/projects/${projectId}`).set('Authorization', bearer(scoped));
    await detail().expect(403);
    await db.roleAssignment.update({
      where: { id: assignment.id },
      data: { expiresAt: null },
    });
    await detail().expect(200);
    await db.role.update({
      where: { id: memberRole },
      data: { isActive: false },
    });
    await detail().expect(403);
    await db.role.update({
      where: { id: memberRole },
      data: { isActive: true },
    });
    await db.companyMember.update({
      where: { id: scopedMembership },
      data: { status: 'SUSPENDED' },
    });
    await detail().expect(403);
    await db.user.update({
      where: { id: scoped },
      data: { status: 'SUSPENDED' },
    });
    await detail().expect(401);
  });

  it('rolls back a project insert when the audit write fails', async () => {
    const original = db.$transaction.bind(db);
    let auditAttempted = false;
    const auditFailure = vi
      .spyOn(db, '$transaction')
      .mockImplementationOnce((work, options) =>
        original(
          (tx) =>
            work(
              new Proxy(tx, {
                get(target, key, receiver) {
                  if (key === 'auditLog')
                    return {
                      create: () => {
                        auditAttempted = true;
                        throw new Error('Simulated audit failure');
                      },
                    };
                  return Reflect.get(target, key, receiver);
                },
              }),
            ),
          options,
        ),
      );
    const code = `${suffix}-rollback`;
    try {
      await api()
        .post('/projects')
        .set('Authorization', bearer())
        .send({ companyId: companyA, code, name: 'Rollback' })
        .expect(500);
    } finally {
      auditFailure.mockRestore();
    }
    expect(auditAttempted).toBe(true);
    expect(
      await db.project.count({ where: { companyId: companyA, code } }),
    ).toBe(0);
  });

  it('enforces activation, closeout, archive, audit, and the shared request entry point', async () => {
    const path = `/projects/${projectId}`;
    const change = (status: string, reason?: string) =>
      api()
        .post(`${path}/transitions`)
        .set('Authorization', bearer())
        .send({
          status,
          reason,
          ...(['COMPLETED', 'CANCELLED'].includes(status)
            ? { externalObligationsAcknowledged: true }
            : {}),
        });
    await change('ACTIVE').expect(409);
    const site = await api()
      .post('/sites')
      .set('Authorization', bearer())
      .send({ projectId, name: 'Main site' })
      .expect(201);
    const siteId = site.body.id;
    await change('ACTIVE').expect(201);
    const body = { companyId: companyA, projectId, siteId };
    const draft = await api()
      .post('/material-requests')
      .set('Authorization', bearer())
      .send(body)
      .expect(201);
    const readiness = await api()
      .get(`${path}/closure`)
      .set('Authorization', bearer())
      .expect(200);
    expect(readiness.body.ready).toBe(false);
    expect(readiness.body.checks).toContainEqual(
      expect.objectContaining({ id: 'requests', count: 1, status: 'BLOCKED' }),
    );
    await change('COMPLETED').expect(409);
    await change('ON_HOLD', 'Waiting for revised project scope').expect(201);
    await api()
      .post('/material-requests')
      .set('Authorization', bearer())
      .send(body)
      .expect(409);
    await api()
      .post(`/material-requests/${draft.body.id}/cancel`)
      .set('Authorization', bearer())
      .expect(201);
    await change('ACTIVE').expect(201);
    await api()
      .post(`${path}/transitions`)
      .set('Authorization', bearer())
      .send({ status: 'COMPLETED' })
      .expect(400);
    await change('COMPLETED').expect(201);
    await api()
      .patch(path)
      .set('Authorization', bearer())
      .send({ name: 'Edit completed project' })
      .expect(409);
    await api()
      .patch(`/sites/${siteId}`)
      .set('Authorization', bearer())
      .send({ address: 'Edit completed site' })
      .expect(409);
    await api()
      .post(`${path}/archive`)
      .set('Authorization', bearer())
      .send({ externalObligationsAcknowledged: true })
      .expect(201);
    await api()
      .patch(path)
      .set('Authorization', bearer())
      .send({ name: 'Edit after archive' })
      .expect(409);
    const activity = await api()
      .get(`${path}/activity?action=PROJECT_ARCHIVED`)
      .set('Authorization', bearer())
      .expect(200);
    expect(activity.body.items).toContainEqual(
      expect.objectContaining({
        actorUserId: admin,
        action: 'PROJECT_ARCHIVED',
      }),
    );
    const archives = await api()
      .get('/projects?archived=true')
      .set('Authorization', bearer())
      .expect(200);
    expect(archives.body.items.map((item: { id: string }) => item.id)).toEqual([
      projectId,
    ]);
  });

  it('commits exactly one conflicting transition with one audit row', async () => {
    const path = `/projects/${concurrentProject}/transitions`;
    const responses = await Promise.all([
      api()
        .post(path)
        .set('Authorization', bearer())
        .send({ status: 'ON_HOLD', reason: 'Testing concurrent transitions' }),
      api()
        .post(path)
        .set('Authorization', bearer())
        .send({ status: 'COMPLETED', externalObligationsAcknowledged: true }),
    ]);
    expect(responses.map(({ status }) => status).sort((a, b) => a - b)).toEqual(
      [201, 409],
    );
    expect(
      await db.auditLog.count({
        where: { entityId: concurrentProject, action: 'PROJECT_TRANSITIONED' },
      }),
    ).toBe(1);
  });
});
