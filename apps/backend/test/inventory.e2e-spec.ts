import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  createInventoryFixture,
  removeInventoryFixture,
  verifyInventoryTestUrl,
  type InventoryFixture,
} from './inventory-fixture.js';

const dbSuite =
  process.env.RUN_DB_INTEGRATION === '1' ? describe : describe.skip;

dbSuite('Smart inventory HTTP and PostgreSQL', () => {
  let app: INestApplication<App>;
  let db: PrismaService;
  let f: InventoryFixture;
  const tokens = new Map<string, string>();
  const api = () => request(app.getHttpServer());
  const bearer = (role = 'admin') => 'Bearer ' + tokens.get(role);
  const get = (path: string, role?: string) =>
    api().get(path).set('Authorization', bearer(role));
  const post = (path: string, body: object, role?: string) =>
    api().post(path).set('Authorization', bearer(role)).send(body);
  const move = (
    stockId: string,
    movementType: string,
    quantity: string,
    extras = {},
    role?: string,
  ) =>
    post(
      '/stock-movements',
      {
        inventoryStockId: stockId,
        requestKey: randomUUID(),
        movementType,
        quantity,
        ...extras,
      },
      role,
    );

  beforeAll(async () => {
    verifyInventoryTestUrl(process.env.DATABASE_URL);
    app = (
      await Test.createTestingModule({ imports: [AppModule] }).compile()
    ).createNestApplication();
    await app.init();
    db = app.get(PrismaService);
    const password = randomUUID();
    f = await createInventoryFixture(db, password);
    for (const role of [
      'admin',
      'reader',
      'counter',
      'expiredReader',
    ] as const) {
      const login = await api()
        .post('/auth/login')
        .send({ email: f[role].user.email, password })
        .expect(201);
      tokens.set(role, login.body.accessToken as string);
    }
  }, 45000);

  afterAll(async () => {
    if (f) await removeInventoryFixture(db, f);
    if (app) await app.close();
  }, 45000);

  it('returns exact commitment balances and unit groups across site and warehouses', async () => {
    const { body } = await get(
      '/inventory/stock/' + f.protectedStock.id,
    ).expect(200);
    expect(body).toMatchObject({
      physicalQuantity: '13',
      usableQuantity: '10.5',
      allocatedQuantity: '4.5',
      reservedQuantity: '3.375',
      reservedWithoutAllocation: '0.125',
      freeQuantity: '5.875',
      availableQuantity: '5.875',
      allocationBalances: [
        {
          allocatedQuantity: '4.5',
          reservedQuantity: '3.25',
          remainingQuantity: '1.25',
        },
      ],
    });
    const dashboard = await get('/inventory/overview').expect(200);
    expect(dashboard.body.counts).toMatchObject({
      materials: 2,
      batches: 6,
      stockRecords: 6,
      locations: 5,
    });
    expect(
      dashboard.body.byUnit.map((row: { unit: string }) => row.unit).sort(),
    ).toEqual(['kg', 'pcs']);
    const legacy = await get('/inventory-stock/summary').expect(200);
    expect(legacy.body.totalQuantity).toBeNull();
    expect(legacy.body.byUnit).toHaveLength(2);
    const filtered = await get('/inventory/stock')
      .query({ q: 'harbor', availability: 'available', pageSize: 1 })
      .expect(200);
    expect(filtered.body.total).toBe(3);
    expect(filtered.body.items).toHaveLength(1);
  });

  it('scopes detail, reports, map, alerts, both movement endpoints, and actions', async () => {
    await get('/inventory/stock/' + f.foreignStock.id).expect(404);
    await get('/inventory/stock/' + f.warehouseStock.id, 'reader').expect(404);
    const foreign = { companyId: f.companyB.id };
    const dashboard = await get('/inventory/overview')
      .query(foreign)
      .expect(200);
    expect(dashboard.body.counts.stockRecords).toBe(0);
    expect(dashboard.body.alerts).toEqual([]);
    expect(
      (await get('/inventory/map').query(foreign).expect(200)).body.items,
    ).toEqual([]);
    const csv = await get('/inventory/export', 'reader')
      .query({ report: 'stock' })
      .expect(200);
    expect(csv.body.csv).toContain('CEM-101');
    expect(csv.body.csv).not.toMatch(/CEM-102|FOREIGN-CONFIDENTIAL/);
    const history = await get('/stock-movements', 'reader').expect(200);
    expect(history.body).toHaveLength(1);
    expect(history.body[0].movementType).toBe('RECEIPT');
    await move(f.protectedStock.id, 'RECEIPT', '1', {}, 'reader').expect(403);
    await get('/inventory/context', 'expiredReader').expect(403);
    await db.role.update({
      where: { id: f.reader.role.id },
      data: { isActive: false },
    });
    try {
      await get('/inventory/context', 'reader').expect(403);
    } finally {
      await db.role.update({
        where: { id: f.reader.role.id },
        data: { isActive: true },
      });
    }
  });

  it('returns material and category activity in the scoped batch lookup', async () => {
    const expected = {
      id: f.early.id,
      isActive: true,
      material: {
        id: f.cement.id,
        baseUnit: 'kg',
        isActive: true,
        category: {
          id: f.category.id,
          name: f.category.name,
          code: f.category.code,
          isActive: true,
        },
      },
    };
    const batchList = await get('/material-batches')
      .query({ companyId: f.companyA.id })
      .expect(200);
    expect(
      (batchList.body as { id: string }[]).find(({ id }) => id === f.early.id),
    ).toMatchObject(expected);
    expect(batchList.body).not.toContainEqual(
      expect.objectContaining({ id: f.foreignBatch.id }),
    );
    await get('/material-batches/' + f.early.id)
      .expect(200)
      .expect(({ body }) => expect(body).toMatchObject(expected));
    await get('/material-batches/' + f.foreignBatch.id).expect(404);
    await get('/material-batches', 'reader').expect(200, []);

    await db.materialCategory.update({
      where: { id: f.category.id },
      data: { isActive: false },
    });
    try {
      const historical = await get('/material-batches')
        .query({ companyId: f.companyA.id, materialId: f.cement.id })
        .expect(200);
      expect(
        (historical.body as { id: string }[]).find(
          ({ id }) => id === f.early.id,
        ),
      ).toMatchObject({
        ...expected,
        material: {
          ...expected.material,
          category: { ...expected.material.category, isActive: false },
        },
      });
    } finally {
      await db.materialCategory.update({
        where: { id: f.category.id },
        data: { isActive: true },
      });
    }
  });

  it('creates zero-stock and low-stock alerts and ranks FIFO, FEFO, and nearby stock', async () => {
    const result = await get('/inventory/overview').expect(200);
    expect(result.body.alerts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'out-of-stock',
          materialId: f.gravel.id,
          quantity: '0',
        }),
        expect.objectContaining({
          type: 'low-stock',
          materialId: f.cement.id,
          quantity: '5.875',
        }),
        expect.objectContaining({
          type: 'expired',
          stockId: f.expiredStock.id,
        }),
        expect.objectContaining({ type: 'expiring', stockId: f.todayStock.id }),
      ]),
    );
    const current = { materialId: f.cement.id, quantity: '18' };
    const fifo = await get('/inventory/recommendations')
      .query({ ...current, strategy: 'FIFO' })
      .expect(200);
    expect(
      fifo.body.items.map((row: { stockId: string }) => row.stockId),
    ).toEqual([
      f.protectedStock.id,
      f.warehouseStock.id,
      f.todayStock.id,
      f.undatedStock.id,
    ]);
    expect(fifo.body.covered).toBe(false);
    expect(fifo.body.remainingQuantity).toBe('1.125');
    const fefo = await get('/inventory/recommendations')
      .query({ ...current, quantity: '8', strategy: 'FEFO' })
      .expect(200);
    expect(fefo.body.covered).toBe(true);
    expect(
      fefo.body.items.map((row: { stockId: string }) => row.stockId),
    ).toEqual([
      f.todayStock.id,
      f.warehouseStock.id,
      f.protectedStock.id,
      f.undatedStock.id,
    ]);
    const nearest = await get('/inventory/map')
      .query({
        materialId: f.cement.id,
        latitude: '32.067',
        longitude: '34.771',
      })
      .expect(200);
    expect(nearest.body.items[0]).toMatchObject({
      id: f.east.id,
      distanceKm: 0,
    });
    expect(nearest.body.missingCoordinates).toEqual([
      expect.objectContaining({ id: f.annex.id, distanceKm: null }),
    ]);
    const most = await get('/inventory/map')
      .query({ materialId: f.cement.id, rank: 'quantity' })
      .expect(200);
    expect(most.body.items[0]).toMatchObject({
      id: f.projectWarehouse.id,
      availableQuantity: '7',
    });
  });

  it('validates opening receipts, durable keys, batch ownership, expiration, and protected stock', async () => {
    const requestKey = randomUUID();
    const opening = {
      requestKey,
      batchId: f.unopened.id,
      locationId: f.east.id,
      movementType: 'RECEIPT',
      quantity: '2.123',
    };
    const [a, b] = await Promise.all([
      post('/stock-movements', opening).expect(201),
      post('/stock-movements', opening).expect(201),
    ]);
    expect(a.body.id).toBe(b.body.id);
    expect(await db.stockMovement.count({ where: { requestKey } })).toBe(1);
    expect(
      await db.auditLog.count({
        where: { entityId: a.body.id as string, action: 'STOCK_RECEIPT' },
      }),
    ).toBe(1);
    await post('/stock-movements', { ...opening, quantity: '2.124' }).expect(
      409,
    );
    await post('/stock-movements', {
      ...opening,
      requestKey: randomUUID(),
      batchId: f.foreignBatch.id,
    }).expect(400);
    const registration = {
      batchId: f.unopened.id,
      locationId: f.annex.id,
      requestKey: randomUUID(),
    };
    const [registered, duplicate] = await Promise.all([
      post('/inventory-stock', registration).expect(201),
      post('/inventory-stock', registration).expect(201),
    ]);
    expect(registered.body.id).toBe(duplicate.body.id);
    expect(registered.body.usableQuantity).toBe('0');
    await move(f.protectedStock.id, 'ISSUE', '0.001').expect(409);
    await move(f.todayStock.id, 'ISSUE', '0.001').expect(201);
    await move(f.expiredStock.id, 'ISSUE', '1').expect(409);
    await move(f.expiredStock.id, 'RECEIPT', '1').expect(409);
    await post('/reservations', {
      requestItemId: f.item.id,
      inventoryStockId: f.expiredStock.id,
      quantity: '1',
    }).expect(409);
    await move(f.warehouseStock.id, 'RECEIPT', '1000000000000000').expect(400);
    await move(f.warehouseStock.id, 'RECEIPT', '0.0001').expect(400);
    await move(f.warehouseStock.id, 'ADJUSTMENT', '1', {
      direction: 'decrease',
      condition: 'usable',
    }).expect(400);
    await move(f.protectedStock.id, 'ADJUSTMENT', '10', {
      direction: 'decrease',
      condition: 'usable',
      reason: 'Count correction',
    }).expect(409);
    await move(f.blockStock.id, 'ADJUSTMENT', '0.125', {
      direction: 'increase',
      condition: 'damaged',
      reason: '=Count correction',
    }).expect(201);
    const [first, second] = await Promise.all([
      move(f.blockStock.id, 'ISSUE', '18'),
      move(f.blockStock.id, 'ISSUE', '18'),
    ]);
    expect([first.status, second.status].sort((a, b) => a - b)).toEqual([
      201, 409,
    ]);
    expect(
      (await get('/inventory/stock/' + f.blockStock.id).expect(200)).body
        .usableQuantity,
    ).toBe('7');
    expect(
      (await get('/inventory/stock/' + f.blockStock.id).expect(200)).body
        .damagedQuantity,
    ).toBe('0.125');
    const today = new Date().toISOString().slice(0, 10);
    const report = await get('/inventory/export')
      .query({
        report: 'movements',
        type: 'ADJUSTMENT',
        from: today,
        to: today,
      })
      .expect(200);
    expect(report.body.csv).toContain("'=Count correction");
    expect(report.body.csv).not.toContain('RECEIPT');
  });

  it('allows scoped thresholds without stock and restricts shared catalog writes', async () => {
    const threshold = {
      locationId: f.centralLocation.id,
      materialId: f.gravel.id,
      minimumQuantity: '2.5',
    };
    const set = (data: object, role?: string) =>
      api()
        .put('/inventory/thresholds')
        .set('Authorization', bearer(role))
        .send(data);
    await set(threshold, 'reader').expect(403);
    await set(threshold).expect(200);
    await set(threshold).expect(200);
    const overview = await get('/inventory/overview')
      .query({ locationId: f.centralLocation.id })
      .expect(200);
    expect(overview.body.alerts).toContainEqual(
      expect.objectContaining({
        type: 'out-of-stock',
        minimumQuantity: '2.5',
        materialId: f.gravel.id,
      }),
    );
    await set({ ...threshold, minimumQuantity: '0' }).expect(200);
    await post('/materials', {
      name: 'Unauthorized material',
      code: f.label,
      categoryId: f.category.id,
      baseUnit: 'kg',
    }).expect(403);
    await post('/material-batches', {
      companyId: f.companyA.id,
      materialId: f.cement.id,
      batchCode: 'cem-101',
    }).expect(409);
    await post('/material-batches', {
      companyId: f.companyA.id,
      materialId: f.cement.id,
      batchCode: 'INVALID-DATES',
      manufacturedAt: '2026-12-05',
      receivedAt: '2026-12-04',
      expiresAt: '2026-12-07',
    }).expect(400);
  });

  it('validates typed specifications and required attributes for designated catalog administrators', async () => {
    vi.stubEnv('INVENTORY_CATALOG_ADMIN_IDS', f.admin.user.id);
    const original = await db.materialCategory.create({
      data: { name: 'Fixture grades', code: 'GRADE-' + f.label },
    });
    let attributeId: string | undefined;
    try {
      const definition = await post('/material-categories/attributes', {
        name: 'Grade',
        code: 'GRADE-' + f.label,
        dataType: 'ENUM',
        enumOptions: ['A', 'B'],
      }).expect(201);
      attributeId = definition.body.id as string;
      await api()
        .put('/material-categories/' + original.id + '/attributes')
        .set('Authorization', bearer())
        .send({
          attributeId,
          isRequired: true,
          isHardConstraint: true,
        })
        .expect(200);
      const material = {
        name: 'Graded fixture',
        code: 'SPEC-' + f.label,
        categoryId: original.id,
        baseUnit: 'kg',
      };
      await post('/materials', material).expect(400);
      await post('/materials', {
        ...material,
        specifications: { [attributeId]: 'C' },
      }).expect(400);
      const saved = await post('/materials', {
        ...material,
        specifications: { [attributeId]: 'A' },
      }).expect(201);
      expect(saved.body.materialAttributeValues).toContainEqual(
        expect.objectContaining({ attributeId, value: 'A' }),
      );
      await api()
        .delete('/materials/' + String(saved.body.id))
        .set('Authorization', bearer())
        .expect(200);
    } finally {
      vi.unstubAllEnvs();
      await db.materialAttributeValue.deleteMany({
        where: { material: { categoryId: original.id } },
      });
      await db.material.deleteMany({ where: { categoryId: original.id } });
      await db.categoryAttribute.deleteMany({
        where: { categoryId: original.id },
      });
      await db.materialCategory.delete({ where: { id: original.id } });
      if (attributeId)
        await db.attributeDefinition.delete({ where: { id: attributeId } });
    }
  });

  it('rolls back the balance and movement if the audit write fails', async () => {
    const original = db.$transaction.bind(db);
    const spy = vi.spyOn(db, '$transaction').mockImplementationOnce(((
      work: (tx: unknown) => Promise<unknown>,
      options: object,
    ) =>
      original(async (tx) => {
        const audit = vi
          .spyOn(tx.auditLog, 'create')
          .mockRejectedValueOnce(new Error('test audit failure'));
        try {
          return await work(tx);
        } finally {
          audit.mockRestore();
        }
      }, options)) as typeof db.$transaction);
    const requestKey = randomUUID();
    try {
      await move(f.warehouseStock.id, 'RECEIPT', '1', { requestKey }).expect(
        500,
      );
    } finally {
      spy.mockRestore();
    }
    expect(await db.stockMovement.count({ where: { requestKey } })).toBe(0);
    expect(
      (await get('/inventory/stock/' + f.warehouseStock.id).expect(200)).body
        .usableQuantity,
    ).toBe('7');
  });

  it('applies a count once, protects stale counts even after balances return, and enforces review roles', async () => {
    const review = (id: string, decision = 'APPLY', role?: string) =>
      post(
        '/inventory/inspections/' + id + '/review',
        { decision, reason: 'Verified physical count' },
        role,
      );
    const count = (
      stockId: string,
      observed = {
        usableQuantity: '6',
        quarantinedQuantity: '0.75',
        damagedQuantity: '0.25',
      },
      role?: string,
    ) =>
      post(
        '/inventory/inspections',
        {
          stockId,
          requestKey: randomUUID(),
          observed,
          conditionNotes: 'Count fixture',
        },
        role,
      );
    await count(f.protectedStock.id, undefined, 'reader').expect(403);
    const counter = await count(
      f.protectedStock.id,
      undefined,
      'counter',
    ).expect(201);
    await review(counter.body.id as string, 'APPLY', 'counter').expect(403);
    await review(counter.body.id as string, 'DISMISS').expect(201);
    const stale = await count(f.warehouseStock.id).expect(201);
    expect(stale.body.status).toBe('REQUIRES_REVIEW');
    const readiness = await get('/projects/' + f.tower.id + '/closure').expect(
      200,
    );
    expect(readiness.body.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'inspections', status: 'BLOCKED' }),
      ]),
    );
    await move(f.warehouseStock.id, 'RECEIPT', '1').expect(201);
    await move(f.warehouseStock.id, 'ISSUE', '1').expect(201);
    await review(stale.body.id as string).expect(409);
    await review(stale.body.id as string, 'DISMISS').expect(201);
    const fresh = await count(f.warehouseStock.id).expect(201);
    const [one, two] = await Promise.all([
      review(fresh.body.id as string).expect(201),
      review(fresh.body.id as string).expect(201),
    ]);
    expect(one.body.resolution).toBe('APPLIED');
    expect(two.body.resolution).toBe('APPLIED');
    expect(
      await db.stockMovement.count({
        where: { referenceId: fresh.body.id as string },
      }),
    ).toBe(3);
    expect(
      (await get('/inventory/stock/' + f.warehouseStock.id).expect(200)).body,
    ).toMatchObject({
      physicalQuantity: '7',
      usableQuantity: '6',
      quarantinedQuantity: '0.75',
      damagedQuantity: '0.25',
    });
  });

  it('keeps historical stock visible and blocks new operations when a project is on hold', async () => {
    await db.project.update({
      where: { id: f.tower.id },
      data: { status: 'ON_HOLD' },
    });
    try {
      await move(f.warehouseStock.id, 'RECEIPT', '1').expect(409);
      const history = await get(
        '/inventory/stock/' + f.warehouseStock.id,
      ).expect(200);
      expect(history.body).toMatchObject({
        active: false,
        availableQuantity: '0',
        usableQuantity: '6',
      });
    } finally {
      await db.project.update({
        where: { id: f.tower.id },
        data: { status: 'ACTIVE' },
      });
    }
  });
});
