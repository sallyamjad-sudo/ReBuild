import { AuthorizationService } from '../auth/authorization.service.js';
/**
 * PostgreSQL integration tests for MatchConfirmationService.
 * Run ONLY against the dedicated rebuild_test_db database:
 * RUN_DB_INTEGRATION=1 DATABASE_URL='postgresql://.../rebuild_test_db?schema=public' \
 *   npx vitest run src/material-matching/match-confirmation.integration.spec.ts
 *
 * Never point these tests at rebuild_db; the URL guard rejects it.
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { MatchConfirmationService } from './match-confirmation.service.js';
import { MaterialMatchingService } from './material-matching.service.js';
import { SemanticMatchingProvider } from './semantic-matching.provider.js';

const enabled = process.env.RUN_DB_INTEGRATION === '1';
const integration = enabled ? describe : describe.skip;
let permissionIds: string[];
const createdPermissions: string[] = [];

const made = {
  company: [] as string[], user: [] as string[], category: [] as string[],
  material: [] as string[], project: [] as string[], site: [] as string[],
  location: [] as string[], batch: [] as string[], stock: [] as string[],
  request: [] as string[], item: [] as string[], result: [] as string[],
};
const track = (kind: keyof typeof made, id: string) => { made[kind].push(id); return id; };
const resetTracking = () => { for (const keys of Object.values(made)) keys.length = 0; };

let db: PrismaClient;
let service: MatchConfirmationService;
let matching: MaterialMatchingService;

// This helper deliberately avoids modifying the ordinary development database.
function requireTestUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new Error('DATABASE_URL is required');
  const url = new URL(raw);
  if (url.pathname !== '/rebuild_test_db' ||
      !['localhost', '127.0.0.1'].includes(url.hostname) ||
      url.port !== '15433') {
    throw new Error('SAFETY STOP: integration tests require localhost:15433/rebuild_test_db');
  }
  return raw;
}

async function cleanFixture() {
  // Delete in foreign-key dependency order, scoped to IDs made by this test.
  if (made.company.length) await db.auditLog.deleteMany({ where: { companyId: { in: made.company } } });
  if (made.item.length) await db.reservation.deleteMany({ where: { requestItemId: { in: made.item } } });
  if (made.result.length) {
    await db.matchConfirmation.deleteMany({ where: { matchResultId: { in: made.result } } });
    await db.matchCandidate.deleteMany({ where: { matchResultId: { in: made.result } } });
    await db.matchResult.deleteMany({ where: { id: { in: made.result } } });
  }
  if (made.item.length) await db.materialRequestItem.deleteMany({ where: { id: { in: made.item } } });
  if (made.request.length) await db.materialRequest.deleteMany({ where: { id: { in: made.request } } });
  if (made.stock.length) await db.inventoryStock.deleteMany({ where: { id: { in: made.stock } } });
  if (made.batch.length) await db.materialBatch.deleteMany({ where: { id: { in: made.batch } } });
  if (made.location.length) await db.inventoryLocation.deleteMany({ where: { id: { in: made.location } } });
  if (made.site.length) await db.site.deleteMany({ where: { id: { in: made.site } } });
  if (made.company.length) {
    const companyId = { in: made.company };
    await db.roleAssignment.deleteMany({ where: { companyMember: { companyId } } });
    await db.rolePermission.deleteMany({ where: { role: { companyId } } });
    await db.role.deleteMany({ where: { companyId } });
    await db.companyMember.deleteMany({ where: { companyId } });
  }
  if (made.project.length) await db.project.deleteMany({ where: { id: { in: made.project } } });
  if (made.material.length) await db.material.deleteMany({ where: { id: { in: made.material } } });
  if (made.category.length) await db.materialCategory.deleteMany({ where: { id: { in: made.category } } });
  if (made.user.length) await db.user.deleteMany({ where: { id: { in: made.user } } });
  if (made.company.length) await db.company.deleteMany({ where: { id: { in: made.company } } });
  resetTracking();
}

/** Create only the minimal real relational fixture required by confirm(). */
async function fixture(quantities: number[], requests: number) {
  const suffix = randomUUID().slice(0, 12);
  const company = await db.company.create({ data: { name: `IT ${suffix}`, status: 'ACTIVE' } });
  track('company', company.id);
  const user = await db.user.create({ data: {
    email: `it-${suffix}@example.invalid`, passwordHash: 'integration-test-only',
    firstName: 'Integration', lastName: 'Tester', status: 'ACTIVE',
  } });
  track('user', user.id);
  const member = await db.companyMember.create({ data: { companyId: company.id, userId: user.id, status: 'ACTIVE' } });
  const role = await db.role.create({ data: { companyId: company.id, code: 'confirm-fixture', name: 'Confirm fixture' } });
  await db.rolePermission.createMany({ data: permissionIds.map((permissionId) => ({ roleId: role.id, permissionId })) });
  await db.roleAssignment.create({ data: {
    roleId: role.id, companyMemberId: member.id, scopeType: 'COMPANY', assignedById: user.id, assignedAt: new Date(),
  } });
  const project = await db.project.create({ data: {
    companyId: company.id, code: `IT-${suffix}`, name: 'Integration project', status: 'ACTIVE',
  } });
  track('project', project.id);
  const site = await db.site.create({ data: {
    projectId: project.id, name: 'Integration site', status: 'ACTIVE',
  } });
  track('site', site.id);
  const location = await db.inventoryLocation.create({ data: {
    companyId: company.id, siteId: site.id, isActive: true,
  } });
  track('location', location.id);
  const category = await db.materialCategory.create({ data: {
    name: 'Integration material category', code: `IT-${suffix}`, isActive: true,
  } });
  track('category', category.id);
  const material = await db.material.create({ data: {
    categoryId: category.id, code: `IT-${suffix}`, name: 'Integration concrete',
    baseUnit: 'm3', isActive: true,
  } });
  track('material', material.id);

  const stocks: string[] = [];
  for (let index = 0; index < quantities.length; index++) {
    const batch = await db.materialBatch.create({ data: {
      materialId: material.id, batchCode: `IT-${suffix}-${index}`,
    } });
    track('batch', batch.id);
    const stock = await db.inventoryStock.create({ data: {
      batchId: batch.id, locationId: location.id, usableQuantity: quantities[index],
    } });
    track('stock', stock.id);
    stocks.push(stock.id);
  }

  const ids: { item: string; result: string }[] = [];
  const total = quantities.reduce((sum, n) => sum + n, 0);
  for (let n = 0; n < requests; n++) {
    const request = await db.materialRequest.create({ data: {
      companyId: company.id, projectId: project.id, siteId: site.id,
      requestedById: user.id, status: 'SUBMITTED', priority: 'NORMAL',
    } });
    track('request', request.id);
    const item = await db.materialRequestItem.create({ data: {
      requestId: request.id, materialId: material.id,
      requestedQuantity: total, unit: 'm3', singleBatchOnly: false,
    } });
    track('item', item.id);
    const result = await db.matchResult.create({ data: {
      requestItemId: item.id, algorithmVersion: 'integration-test',
      status: 'FULL_MATCH', requestedQuantity: total,
      proposedCoveredQuantity: total, remainingQuantity: 0, executedAt: new Date(),
    } });
    track('result', result.id);
    for (let index = 0; index < stocks.length; index++) {
      await db.matchCandidate.create({ data: {
        matchResultId: result.id, inventoryStockId: stocks[index],
        eligibleQuantity: quantities[index], proposedQuantity: quantities[index],
        matchScore: 100, rank: index + 1,
      } });
    }
    ids.push({ item: item.id, result: result.id });
  }
  return { userId: user.id, items: ids, stocks };
}

integration('Match confirmation — real PostgreSQL integration', () => {
  beforeAll(async () => {
    const url = requireTestUrl();
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    await db.$connect();
    const actual = await db.$queryRawUnsafe<Array<{ database_name: string }>>(
      'SELECT current_database() AS database_name',
    );
    if (actual[0]?.database_name !== 'rebuild_test_db') {
      await db.$disconnect();
      throw new Error('SAFETY STOP: connected to the wrong database');
    }
    permissionIds = await Promise.all(['material_matching.confirm', 'material_matching.run', 'reservation.create'].map(async (code) => {
      const existing = await db.permission.findUnique({ where: { code } });
      if (existing && !existing.isActive) throw new Error('Required permission is disabled in the dedicated database');
      if (existing) return existing.id;
      const [resource, action] = code.split('.');
      const permission = await db.permission.create({ data: { code, action, resource, isActive: true } });
      createdPermissions.push(permission.id);
      return permission.id;
    }));
    const prisma = db as unknown as PrismaService;
    service = new MatchConfirmationService(prisma, new AuthorizationService(prisma));
    matching = new MaterialMatchingService(prisma, new AuthorizationService(prisma), new SemanticMatchingProvider());
  });

  afterEach(async () => {
    if (!db) return;
    await cleanFixture();
  });
  afterAll(async () => {
    if (!db) return;
    try {
      if (createdPermissions.length) await db.permission.deleteMany({ where: { id: { in: createdPermissions }, rolePermissions: { none: {} } } });
    } finally {
      await db.$disconnect();
    }
  });

  it('rolls back the confirmation AND first reservation when the second insert fails', async () => {
    const data = await fixture([6, 4], 1);
    const target = data.items[0];

    const original = db.$transaction.bind(db);
    let attemptedInserts = 0;
    const injectFault = vi.spyOn(db, '$transaction').mockImplementationOnce((work, options) =>
      original((tx) => work(new Proxy(tx, {
        get(target, key, receiver) {
          if (key === 'reservation') return new Proxy(target.reservation, {
            get(reservations, operation, delegate) {
              if (operation === 'create') return (args: Prisma.ReservationCreateArgs) => {
                attemptedInserts++;
                if (attemptedInserts === 2) throw new Error('intentional integration test failure');
                return reservations.create(args);
              };
              return Reflect.get(reservations, operation, delegate);
            },
          });
          return Reflect.get(target, key, receiver);
        },
      })), options));
    try {
      await expect(service.confirm(target.result, { confirmedById: data.userId }))
        .rejects.toThrow('intentional integration test failure');
    } finally {
      injectFault.mockRestore();
    }
    expect(attemptedInserts).toBe(2);

    expect(await db.matchConfirmation.count({ where: { matchResultId: target.result } })).toBe(0);
    expect(await db.reservation.count({ where: { requestItemId: target.item } })).toBe(0);
  });

  it('prevents overbooking when two results compete for the same 10 units', async () => {
    const data = await fixture([10], 2);
    const attempts = await Promise.allSettled(data.items.map((entry) =>
      service.confirm(entry.result, { confirmedById: data.userId }),
    ));
    const succeeded = attempts.filter((outcome) => outcome.status === 'fulfilled');
    const failed = attempts.filter((outcome) => outcome.status === 'rejected');

    const reservations = await db.reservation.findMany({
      where: { inventoryStockId: data.stocks[0], status: 'ACTIVE' },
    });
    const sum = reservations.reduce((n, r) => n + Number(r.quantity), 0);
    const confirmations = await db.matchConfirmation.count({
      where: { matchResultId: { in: data.items.map((entry) => entry.result) } },
    });

    expect(succeeded).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(sum).toBe(10);
    expect(confirmations).toBe(1);
  });

  it('prevents concurrent results from exceeding the same item demand when stock could cover both', async () => {
    const data = await fixture([30], 1);
    const { item } = data.items[0];
    await db.materialRequestItem.update({ where: { id: item }, data: { requestedQuantity: 10 } });
    const first = await matching.runMatching(item, data.userId);
    const second = await matching.runMatching(item, data.userId);
    const ids = [track('result', first.id!), track('result', second.id!)];
    const outcomes = await Promise.allSettled(ids.map((id) => service.confirm(id, { confirmedById: data.userId })));
    const reserved = await db.reservation.aggregate({ where: { requestItemId: item }, _sum: { quantity: true } });
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(reserved._sum.quantity?.toString()).toBe('10');
  });

  it('rolls back reservations and confirmation if writing the audit event fails', async () => {
    const data = await fixture([10], 1);
    const target = data.items[0];
    const original = db.$transaction.bind(db);
    const injected = vi.spyOn(db, '$transaction').mockImplementationOnce((work, options) =>
      original((tx) => work(new Proxy(tx, {
        get(delegate, key, receiver) {
          if (key === 'auditLog') return { create: () => { throw new Error('required audit unavailable'); } };
          return Reflect.get(delegate, key, receiver);
        },
      })), options));
    try {
      await expect(service.confirm(target.result, { confirmedById: data.userId })).rejects.toThrow('required audit unavailable');
    } finally {
      injected.mockRestore();
    }
    expect(await db.matchConfirmation.count({ where: { matchResultId: target.result } })).toBe(0);
    expect(await db.reservation.count({ where: { requestItemId: target.item } })).toBe(0);
  });

  it('blocks a newly inactive source and a newly inactive destination', async () => {
    const data = await fixture([10], 1);
    const { item } = data.items[0];
    const current = await matching.runMatching(item, data.userId);
    const id = track('result', current.id!);
    await db.inventoryLocation.update({ where: { id: made.location[0] }, data: { isActive: false } });
    await expect(service.confirm(id, { confirmedById: data.userId })).rejects.toThrow('Run matching again');
    await db.site.update({ where: { id: made.site[0] }, data: { status: 'INACTIVE' } });
    await expect(service.confirm(id, { confirmedById: data.userId })).rejects.toThrow('Destination site is inactive');
    expect(await db.reservation.count({ where: { requestItemId: item } })).toBe(0);
  });

  it('blocks confirmation after a previously valid mandatory specification changes', async () => {
    const data = await fixture([10], 1);
    const attribute = await db.attributeDefinition.create({
      data: { code: randomUUID(), name: 'Compressive strength', dataType: 'NUMBER', unit: 'MPa' },
    });
    try {
      await db.categoryAttribute.create({ data: { categoryId: made.category[0], attributeId: attribute.id, isHardConstraint: true } });
      await db.materialAttributeValue.create({ data: { materialId: made.material[0], attributeId: attribute.id, value: 30 } });
      const result = await matching.runMatching(data.items[0].item, data.userId);
      const id = track('result', result.id!);
      await db.materialAttributeValue.updateMany({ where: { attributeId: attribute.id }, data: { value: 40 } });
      await expect(service.confirm(id, { confirmedById: data.userId })).rejects.toThrow('specifications or commitments changed');
      expect(await db.reservation.count({ where: { requestItemId: data.items[0].item } })).toBe(0);
    } finally {
      await db.materialAttributeValue.deleteMany({ where: { attributeId: attribute.id } });
      await db.categoryAttribute.deleteMany({ where: { attributeId: attribute.id } });
      await db.attributeDefinition.delete({ where: { id: attribute.id } });
    }
  });

  it('keeps only the committed batch in operational candidates and rejects duplicate confirmation', async () => {
    const data = await fixture([10, 100], 1);
    const { item } = data.items[0];
    await db.materialRequestItem.update({ where: { id: item }, data: { singleBatchOnly: true, requestedQuantity: 10 } });
    await db.reservation.create({ data: { requestItemId: item, inventoryStockId: data.stocks[0],
      quantity: 1, status: 'CONSUMED', reservedById: data.userId, reservedAt: new Date() } });
    const current = await matching.runMatching(item, data.userId);
    const id = track('result', current.id!);
    expect(current.matchCandidates.map((candidate) => candidate.inventoryStockId)).toEqual([data.stocks[0]]);
    const confirmation = await service.confirm(id, { confirmedById: data.userId });
    expect(confirmation.reservations[0].quantity.toString()).toBe('9');
    await expect(service.confirm(id, { confirmedById: data.userId })).rejects.toThrow('already confirmed');
    expect(await db.inventoryStock.findUnique({ where: { id: data.stocks[0] } }).then(stock => stock?.usableQuantity.toString())).toBe('10');
  });
});
