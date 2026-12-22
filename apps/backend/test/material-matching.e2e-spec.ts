import { randomUUID } from 'node:crypto';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { SemanticMatchingProvider } from '../src/material-matching/semantic-matching.provider.js';
import { MaterialMatchingService } from '../src/material-matching/material-matching.service.js';
import { createInventoryFixture, removeInventoryFixture, verifyInventoryTestUrl, type InventoryFixture } from './inventory-fixture.js';

const dbSuite = process.env.RUN_DB_INTEGRATION === '1' ? describe : describe.skip;

dbSuite('Material matching HTTP contract on PostgreSQL', () => {
  let app: INestApplication<App>;
  let db: PrismaService;
  let fixture: InventoryFixture;
  let diameter: string;
  let otherSite: string;
  const tokens = new Map<string, string>();
  const permissionsCreated: string[] = [];
  const embed = vi.fn(async (texts: string[]) => texts.map((_, index) => Float32Array.of(1, index)));
  const api = () => request(app.getHttpServer());
  const bearer = (role = 'admin') => 'Bearer ' + tokens.get(role);
  const runPath = (itemId: string) => `/material-matching/request-items/${itemId}`;
  const resultPath = (id: string) => `/material-matching/results/${id}`;
  const get = (path: string, role?: string) => api().get(path).set('Authorization', bearer(role));
  const post = (path: string, body: object, role?: string) => api().post(path).set('Authorization', bearer(role)).send(body);
  const specs = (value = 16) => ({
    version: 1, allowAlternatives: true, description: 'حديد تسليح',
    attributes: [{ attributeId: diameter, operator: 'eq', value, unit: 'mm' }],
  });

  beforeAll(async () => {
    verifyInventoryTestUrl(process.env.DATABASE_URL);
    app = (await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SemanticMatchingProvider)
      .useValue({ embed, status: () => ({ state: 'READY', model: 'controlled-test-provider' }) })
      .compile()).createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
    db = app.get(PrismaService);
    const password = randomUUID();
    fixture = await createInventoryFixture(db, password);
    const attribute = await db.attributeDefinition.create({ data: {
      code: randomUUID(), name: 'Fixture diameter', dataType: 'NUMBER', unit: 'mm',
    } });
    diameter = attribute.id;
    await db.categoryAttribute.create({ data: { categoryId: fixture.category.id, attributeId: diameter, isHardConstraint: true } });
    await db.materialAttributeValue.createMany({ data: [
      { materialId: fixture.cement.id, attributeId: diameter, value: 16 },
      { materialId: fixture.gravel.id, attributeId: diameter, value: 16 },
      { materialId: fixture.block.id, attributeId: diameter, value: 12 },
    ] });
    const variant = await db.material.create({ data: {
      categoryId: fixture.category.id, code: `MM-ALT-${fixture.label}`, name: 'Permitted alternative', baseUnit: fixture.cement.baseUnit,
      materialAttributeValues: { create: { attributeId: diameter, value: 16 } },
    } });
    const batch = await db.materialBatch.create({ data: { materialId: variant.id, ownerCompanyId: fixture.companyA.id, batchCode: 'MM-ALT' } });
    await db.inventoryStock.create({ data: { batchId: batch.id, locationId: fixture.east.id, usableQuantity: '90' } });
    const rejected = await db.material.create({ data: {
      categoryId: fixture.category.id, code: `MM-WRONG-${fixture.label}`, name: 'Incompatible diameter', baseUnit: fixture.cement.baseUnit,
      materialAttributeValues: { create: { attributeId: diameter, value: 12 } },
    } });
    const wrongBatch = await db.materialBatch.create({ data: { materialId: rejected.id, ownerCompanyId: fixture.companyA.id, batchCode: 'MM-WRONG' } });
    await db.inventoryStock.create({ data: { batchId: wrongBatch.id, locationId: fixture.east.id, usableQuantity: '90' } });
    vi.stubEnv('MATCHING_ADVISORY_SUBSTITUTIONS', JSON.stringify([{
      companyId: fixture.companyA.id, requestedCode: fixture.cement.code, alternativeCode: variant.code, reference: 'Test policy 01',
    }]));
    const civic = await db.site.findFirstOrThrow({ where: { projectId: fixture.civic.id } });
    otherSite = civic.id;
    const codes = ['material_requests.read', 'material_requests.create', 'material_requests.update',
      'material_requests.submit', 'material_matching.run', 'material_matching.read', 'material_matching.confirm'];
    for (const code of codes) {
      const [resource, action] = code.split('.');
      const existing = await db.permission.findUnique({ where: { code } });
      const permission = existing ?? await db.permission.create({ data: { code, resource, action } });
      if (!existing) permissionsCreated.push(permission.id);
      await db.rolePermission.createMany({ data: [
        { roleId: fixture.admin.role.id, permissionId: permission.id },
        ...(code.startsWith('material_matching') ? [{ roleId: fixture.reader.role.id, permissionId: permission.id }] : []),
      ], skipDuplicates: true });
    }
    for (const role of ['admin', 'reader', 'counter'] as const) {
      const response = await api().post('/auth/login').send({ email: fixture[role].user.email, password }).expect(201);
      tokens.set(role, response.body.accessToken as string);
    }
  }, 45_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    if (fixture) {
      const where = { requestItem: { request: { companyId: fixture.companyA.id } } };
      await db.reservation.deleteMany({ where: { matchConfirmation: { matchResult: where } } });
      await db.matchConfirmation.deleteMany({ where: { matchResult: where } });
      await db.matchCandidate.deleteMany({ where: { matchResult: where } });
      await db.matchResult.deleteMany({ where });
      if (diameter) {
        await db.materialAttributeValue.deleteMany({ where: { attributeId: diameter } });
        await db.categoryAttribute.deleteMany({ where: { attributeId: diameter } });
        await db.attributeDefinition.delete({ where: { id: diameter } });
      }
      await removeInventoryFixture(db, fixture);
      await db.permission.deleteMany({ where: { id: { in: permissionsCreated }, rolePermissions: { none: {} } } });
    }
    if (app) await app.close();
  }, 45_000);

  async function openRequest(materialId: string, siteId = fixture.towerSite.id, projectId = fixture.tower.id) {
    const response = await post('/material-requests', {
      companyId: fixture.companyA.id, projectId, siteId,
      items: [{ materialId, requestedQuantity: '1.125', technicalRequirements: specs() }],
    }).expect(201);
    await post(`/material-requests/${response.body.id}/submit`, {}).expect(201);
    return response.body.materialRequestItems[0].id as string;
  }

  it('creates, adds, edits, validates, and submits a versioned request', async () => {
    const { body } = await post('/material-requests', {
      companyId: fixture.companyA.id, projectId: fixture.tower.id, siteId: fixture.towerSite.id,
      items: [{ materialId: fixture.cement.id, requestedQuantity: '1.125', technicalRequirements: specs() }],
    }).expect(201);
    const path = `/material-requests/${body.id}`;
    expect(body.materialRequestItems[0].technicalRequirements).toEqual(specs());
    const additional = await post(path + '/items', { materialId: fixture.cement.id, requestedQuantity: '2.025', technicalRequirements: specs() }).expect(201);
    await api().patch(path + '/items/' + additional.body.id).set('Authorization', bearer()).send({ technicalRequirements: specs(18) }).expect(400);
    const edited = await api().patch(path + '/items/' + additional.body.id).set('Authorization', bearer()).send({
      technicalRequirements: { ...specs(), attributes: [] },
    }).expect(200);
    expect(edited.body.technicalRequirements.attributes).toEqual([]);
    await post(path + '/submit', {}).expect(201);
    await api().patch(path + '/items/' + additional.body.id).set('Authorization', bearer()).send({ requestedQuantity: '2' }).expect(409);
  });

  it('preserves the optimizer contract and isolates permitted and unsafe advisories', async () => {
    const item = await openRequest(fixture.cement.id);
    const standard = (await post(runPath(item) + '/run', {}).expect(201)).body;
    const ai = (await post(runPath(item) + '/run', { mode: 'AI_ASSISTED' }).expect(201)).body;
    expect(ai).toMatchObject({ requestItemId: item, algorithmVersion: '2.0.0', status: 'FULL_MATCH',
      metadata: { requestedMode: 'AI_ASSISTED', actualMode: 'AI_ASSISTED' } });
    expect(ai.advisoryAlternatives.map((alternative: { classification: string }) => alternative.classification))
      .toEqual(['PERMITTED_ALTERNATIVE', 'TECHNICALLY_INCOMPATIBLE']);
    expect(ai.matchCandidates).toHaveLength(standard.matchCandidates.length);
    expect(ai.matchCandidates.some((candidate: { proposedQuantity: string }) => candidate.proposedQuantity === '0')).toBe(true);
    const latest = await db.matchResult.findFirstOrThrow({
      where: { requestItemId: item, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      include: { matchCandidates: { orderBy: { rank: 'asc' },
        include: { inventoryStock: { include: { batch: true, location: true } } } } },
      orderBy: { executedAt: 'desc' },
    });
    expect(latest.id).toBe(ai.id);
    expect(latest.matchCandidates.every(row => !!row.inventoryStockId && row.eligibleQuantity.gt(0) &&
      row.inventoryStock.batch.materialId === fixture.cement.id &&
      row.inventoryStock.location.companyId === fixture.companyA.id)).toBe(true);
    const preview = (await post(runPath(item) + '/compare', {}).expect(201)).body;
    expect(preview.standard.id).toBeNull();
    expect(preview.aiAssisted.id).toBeNull();
    expect(preview.standard.executedAt).toBe(preview.aiAssisted.executedAt);
    expect((await get(runPath(item) + '/results').expect(200)).body.map((row: { id: string }) => row.id)).toEqual([ai.id, standard.id]);
    expect(await db.reservation.count({ where: { requestItemId: item } })).toBe(0);
  });

  it('creates holds atomically and blocks repeat or unauthorized confirmation', async () => {
    const item = await openRequest(fixture.cement.id);
    const { body } = await post(runPath(item) + '/run', { mode: 'STANDARD' }).expect(201);
    const stockId = body.matchCandidates[0].inventoryStockId as string;
    const before = await db.inventoryStock.findUniqueOrThrow({ where: { id: stockId } });
    const path = resultPath(body.id) + '/confirm';
    await post(path, {}, 'counter').expect(403);
    const confirmation = await post(path, {}).expect(201);
    expect(confirmation.body.reservations[0]).toMatchObject({ quantity: '1.125', status: 'ACTIVE' });
    expect(await db.inventoryStock.findUniqueOrThrow({ where: { id: stockId } })).toEqual(before);
    await post(path, {}).expect(409);
    expect((await get(resultPath(body.id)).expect(200)).body.matchConfirmation.id).toBe(confirmation.body.id);
  });

  it('checks destination scope even when NO_MATCH has zero source rows', async () => {
    const item = await openRequest(fixture.gravel.id, otherSite, fixture.civic.id);
    const path = runPath(item);
    const { body } = await post(path + '/run', {}).expect(201);
    expect(body).toMatchObject({ status: 'NO_MATCH', matchCandidates: [] });
    await post(path + '/run', {}, 'reader').expect(403);
    await post(path + '/compare', {}, 'reader').expect(403);
    await get(path + '/results', 'reader').expect(403);
    await get(resultPath(body.id), 'reader').expect(403);
    await post(resultPath(body.id) + '/confirm', {}, 'reader').expect(403);
    await api().get(resultPath(body.id)).expect(401);
    await expect(app.get(MaterialMatchingService).findOne(body.id, fixture.reader.user.id)).rejects.toThrow();
  });
});
