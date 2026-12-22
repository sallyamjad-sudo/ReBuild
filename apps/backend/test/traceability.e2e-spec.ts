import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PNG } from 'pngjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDamageFixture,
  damageFixtureClient,
} from '../prisma/damage-fixture.js';
import { grantTraceabilityFixture } from '../prisma/traceability-fixture.js';
import { AppModule } from '../src/app.module.js';
import { encodeIdentifier } from '../src/traceability/traceability-policy.js';
import {
  invalidThreshold,
  revokedThreshold,
} from '../src/traceability/traceability-scan.service.js';
import { requireQaDatabaseUrl } from './qa-database-safety.js';

type Identifier = {
  id: string;
  value: string;
  targetId: string;
  type: string;
  status: string;
};
describe.skipIf(process.env.RUN_DB_INTEGRATION !== '1')(
  'Traceability HTTP and PostgreSQL',
  () => {
    let app: INestApplication;
    let db: ReturnType<typeof damageFixtureClient>;
    let fixture: Awaited<ReturnType<typeof createDamageFixture>>;
    const tokens = new Map<string, string>();
    const base = '/traceability';
    const bearer = (role: string) => 'Bearer ' + tokens.get(role);
    const post = (path: string, body: object, role = 'operator') =>
      request(app.getHttpServer())
        .post(path)
        .set('Authorization', bearer(role))
        .send(body);
    const get = (path: string, role = 'operator') =>
      request(app.getHttpServer()).get(path).set('Authorization', bearer(role));
    const scan = (payload: string, extra: object = {}, role = 'operator') =>
      post(
        base + '/scans',
        {
          payload,
          source: 'MANUAL',
          scanType: 'LOOKUP',
          requestKey: randomUUID(),
          ...extra,
        },
        role,
      );
    const generation = (
      targetId: string,
      kind: 'BATCH' | 'STOCK',
      type = 'QR',
      role = 'operator',
    ) => post(base + '/codes', { items: [{ kind, targetId, type }] }, role);
    const make = async (
      targetId: string,
      kind: 'BATCH' | 'STOCK',
      type = 'QR',
    ) =>
      (
        (await generation(targetId, kind, type).expect(201)).body
          .items as Identifier[]
      )[0];
    const passport = (kind: string, id: string) =>
      base + '/passports/' + kind + '/' + id;
    let initial: Identifier;
    let surviving: Identifier;

    beforeAll(async () => {
      const database = new URL(requireQaDatabaseUrl()).pathname.slice(1);
      db = damageFixtureClient(database);
      fixture = await createDamageFixture(db, database);
      await grantTraceabilityFixture(
        db,
        database,
        fixture.company.id,
        fixture.users,
      );
      const mod = await Test.createTestingModule({
        imports: [AppModule],
      }).compile();
      app = mod.createNestApplication();
      await app.init();
      for (const user of fixture.users) {
        const session = await request(app.getHttpServer())
          .post('/auth/login')
          .send({ email: user.email, password: user.password })
          .expect(201);
        tokens.set(user.role, session.body.accessToken as string);
      }
    }, 45000);
    afterAll(async () => {
      await app?.close();
      await db?.$disconnect();
    });

    it('persists one active code per type, enforces ownership and serves real authorized labels', async () => {
      const stock = fixture.stock[0];
      await get(base + '/dashboard', 'restricted').expect(403);
      await generation(stock.id, 'STOCK', 'QR', 'observer').expect(403);
      await generation(stock.id, 'STOCK', 'QR', 'outside-company').expect(404);
      const both = await Promise.all([
        generation(stock.id, 'STOCK'),
        generation(stock.id, 'STOCK'),
      ]);
      expect(both.map((row) => row.status)).toEqual([201, 201]);
      initial = (both[0].body.items as Identifier[])[0];
      expect(both[1].body.items[0].id).toBe(initial.id);
      const reused = await generation(stock.id, 'STOCK').expect(201);
      expect(reused.body.items[0].value).toBe(initial.value);
      const batchCode = await make(stock.batchId, 'BATCH');
      const paired = await post(base + '/codes', {
        items: [
          { kind: 'STOCK', targetId: stock.id, type: 'BARCODE' },
          { kind: 'BATCH', targetId: stock.batchId, type: 'BARCODE' },
        ],
      }).expect(201);
      expect(paired.body.items).toHaveLength(2);
      expect(batchCode.value).not.toBe(initial.value);
      const kinds = async (filter = '') =>
        (await get(base + '/codes' + filter).expect(200)).body.items
          .map((row: { kind: string }) => row.kind)
          .sort();
      expect(await kinds()).toEqual(['BATCH', 'BATCH', 'STOCK', 'STOCK']);
      expect(await kinds('?kind=BATCH')).toEqual(['BATCH', 'BATCH']);
      expect(await kinds('?kind=STOCK')).toEqual(['STOCK', 'STOCK']);
      const legit = {
        companyId: fixture.company.id,
        generatedAt: new Date(),
        codeType: 'QR' as const,
        status: 'ACTIVE' as const,
      };
      await expect(
        db.traceabilityCode.create({
          data: { ...legit, codeValue: encodeIdentifier() },
        }),
      ).rejects.toThrow();
      await expect(
        db.traceabilityCode.create({
          data: {
            ...legit,
            codeValue: encodeIdentifier(),
            materialBatchId: stock.batchId,
            inventoryStockId: stock.id,
          },
        }),
      ).rejects.toThrow();
      const otherCompany = (
        await db.companyMember.findFirstOrThrow({
          where: {
            userId: fixture.users.find((row) => row.role === 'outside-company')!
              .id,
          },
        })
      ).companyId;
      await expect(
        db.traceabilityCode.create({
          data: {
            ...legit,
            companyId: otherCompany,
            codeValue: encodeIdentifier(),
            inventoryStockId: stock.id,
          },
        }),
      ).rejects.toThrow();
      await expect(
        db.traceabilityCode.create({
          data: {
            ...legit,
            codeValue: initial.value,
            inventoryStockId: fixture.stock[1].id,
          },
        }),
      ).rejects.toThrow();
      await get(base + '/codes/' + initial.id + '/label?combined=true')
        .expect(200)
        .expect('Content-Type', /image\/svg\+xml/);
      await get(base + '/codes/' + initial.id + '/label?symbol=true')
        .expect(200)
        .expect('Content-Type', /image\/png/);
      await get(base + '/codes/' + initial.id + '/label', 'observer').expect(
        403,
      );
      await get(
        base + '/codes/' + initial.id + '/label',
        'outside-company',
      ).expect(404);
      await get(base + '/codes/' + randomUUID()).expect(404);
    });

    it('preserves scans on revocation, replaces once, and never exposes a foreign identifier', async () => {
      const stock = fixture.stock[0];
      const key = randomUUID();
      const before = await db.inventoryStock.findUniqueOrThrow({
        where: { id: stock.id },
      });
      const lookup = await scan(initial.value, { requestKey: key }).expect(201);
      expect(lookup.body).toMatchObject({
        result: 'SUCCESS',
        identifier: { id: initial.id },
      });
      await scan(initial.value, { requestKey: key })
        .expect(201)
        .expect(({ body }) => expect(body.eventId).toBe(lookup.body.eventId));
      expect(
        await db.scanEvent.count({ where: { traceabilityCodeId: initial.id } }),
      ).toBe(1);
      await scan(encodeIdentifier(), { requestKey: key }).expect(409);
      expect(
        await db.inventoryStock.findUniqueOrThrow({ where: { id: stock.id } }),
      ).toEqual(before);
      const unknown = await scan(
        encodeIdentifier(),
        {},
        'outside-company',
      ).expect(201);
      const outside = await scan(initial.value, {}, 'outside-company').expect(
        201,
      );
      expect(outside.body).toMatchObject({
        reasonCode: unknown.body.reasonCode,
        result: unknown.body.result,
      });
      expect(outside.body.identifier).toBeUndefined();
      await scan('https://example.invalid/?code=' + initial.value)
        .expect(201)
        .expect(({ body }) => expect(body.reasonCode).toBe('MALFORMED'));
      expect(
        await db.traceabilityAttempt.count({
          where: {
            scannedById: fixture.users.find(
              (row) => row.role === 'outside-company',
            )!.id,
          },
        }),
      ).toBe(2);
      const path = base + '/codes/' + initial.id;
      await post(
        path + '/revoke',
        { reason: 'Unreadable label' },
        'observer',
      ).expect(403);
      await post(path + '/revoke', { reason: 'Unreadable label' }).expect(201);
      await get(path + '/label').expect(409);
      await scan(initial.value, { requestKey: key })
        .expect(201)
        .expect(({ body }) => expect(body.reasonCode).toBe('REVOKED'));
      await scan(initial.value).expect(201);
      const issue = () =>
        post(path + '/replace', { reason: 'Print replacement' });
      const replacements = await Promise.all([issue(), issue()]);
      expect(replacements.map((row) => row.status)).toEqual([201, 201]);
      surviving = replacements[0].body as Identifier;
      expect(replacements[1].body.id).toBe(surviving.id);
      expect(surviving.value).not.toBe(initial.value);
      expect(surviving.targetId).toBe(stock.id);
      expect(
        await db.traceabilityCode.findUniqueOrThrow({
          where: { id: surviving.id },
        }),
      ).toMatchObject({ replacesId: initial.id });
      const history = await get(base + '/scans').expect(200);
      expect(history.body.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            result: 'SUCCESS',
            identifier: expect.objectContaining({
              id: initial.id,
              status: 'REVOKED',
            }),
          }),
        ]),
      );
      const notices = await get('/notifications').expect(200);
      expect(
        notices.body.items.filter(
          (row: { eventType: string }) =>
            row.eventType === 'TRACEABILITY_REPLACED',
        ),
      ).toHaveLength(1);
      await get(base + '/scans', 'restricted').expect(403);
    });

    it('opens the existing damage entry point and exposes real damage history with protected evidence', async () => {
      const stock = fixture.stock[0];
      const check = await scan(surviving.value).expect(201);
      expect(check.body.actions).toEqual(
        expect.arrayContaining([
          {
            label: expect.stringMatching(/Report damage/),
            href: '/damage-waste?stock=' + stock.id,
          },
        ]),
      );
      const prefill = await get(
        '/damage-waste/stock?stockId=' + stock.id,
      ).expect(200);
      expect(prefill.body.items).toHaveLength(1);
      await get('/damage-waste/stock?stockId=' + stock.id, 'other-site')
        .expect(200)
        .expect(({ body }) => expect(body.items).toEqual([]));
      const report = await post('/damage-waste/reports', {
        stockId: stock.id,
        source: 'USABLE',
        quantity: '20',
        reason: 'STORAGE_DAMAGE',
        description: 'Traceability QA quarantine fixture',
        requestKey: randomUUID(),
      }).expect(201);
      const image = new PNG({ width: 1, height: 1 });
      image.data.set([90, 120, 130, 255]);
      await request(app.getHttpServer())
        .post('/damage-waste/reports/' + report.body.id + '/evidence')
        .set('Authorization', bearer('operator'))
        .field('stage', 'INITIAL')
        .field('requestKey', randomUUID())
        .attach('file', PNG.sync.write(image), {
          filename: 'synthetic-qa.png',
          contentType: 'image/png',
        })
        .expect(201);
      const context = await get(passport('STOCK', stock.id)).expect(200);
      expect(context.body.totals).toMatchObject({
        physical: '100',
        usable: '80',
        quarantined: '20',
      });
      expect(context.body.damage).toEqual([
        expect.objectContaining({
          id: report.body.id,
          reportedQuantity: '20',
          status: 'REPORTED',
        }),
      ]);
      const evidence = context.body.damage[0].evidence;
      expect(evidence).toEqual([expect.objectContaining({ stage: 'INITIAL' })]);
      const photo =
        '/damage-waste/reports/' +
        report.body.id +
        '/evidence/' +
        evidence[0].id;
      await get(photo)
        .expect(200)
        .expect('Content-Type', /image\/png/);
      await get(photo, 'observer').expect(403);
      await get(passport('STOCK', stock.id), 'observer')
        .expect(200)
        .expect(({ body }) => {
          expect(body.damage[0].evidence).toEqual([]);
        });
      expect(context.body.timeline.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: 'QUARANTINED', quantity: '20' }),
          expect.objectContaining({ type: 'REPORTED', quantity: '20' }),
        ]),
      );
      await get(passport('STOCK', stock.id), 'other-site').expect(404);
      await get(passport('STOCK', stock.id), 'outside-company').expect(404);
      await get(passport('STOCK', stock.id), 'restricted').expect(404);
      await get(passport('BATCH', stock.batchId) + '?pageSize=1')
        .expect(200)
        .expect(({ body }) => expect(body.timeline.next).toBeTruthy());
    });

    it('validates dispatch and receipt through logistics and scopes split batch passports', async () => {
      const stock = fixture.stock[1];
      const source = await make(stock.id, 'STOCK');
      const batch = await make(stock.batchId, 'BATCH');
      const wrong = await make(fixture.stock[0].batchId, 'BATCH');
      const created = await post(
        '/transfer-logistics/request-items/' + fixture.item.id + '/transfers',
        { reservationId: fixture.reservation.id, quantity: '8' },
      ).expect(201);
      const shipmentId = created.body.id as string;
      const url = '/transfer-logistics/transfers/' + shipmentId;
      const operate = (action: string) => post(url + '/actions', { action });
      const input = { scanType: 'DISPATCH', shipmentId };
      await scan(source.value, input)
        .expect(201)
        .expect(({ body }) => expect(body.result).toBe('DENIED'));
      const waiting = await operate('READY').expect(201);
      const approval = waiting.body.approval.id as string;
      const details = await get(
        '/approvals/requests/' + approval,
        'approver',
      ).expect(200);
      await post(
        '/approvals/requests/' + approval + '/decisions',
        { decision: 'APPROVED', stepId: details.body.stages[0].id },
        'approver',
      ).expect(201);
      await operate('READY').expect(201);
      await scan(wrong.value, input)
        .expect(201)
        .expect(({ body }) => expect(body.reasonCode).toBe('WRONG_BATCH'));
      const before = await db.inventoryStock.findUniqueOrThrow({
        where: { id: stock.id },
      });
      await scan(source.value, input)
        .expect(201)
        .expect(({ body }) => expect(body.reasonCode).toBe('CONTEXT_VALID'));
      expect(
        await db.inventoryStock.findUniqueOrThrow({ where: { id: stock.id } }),
      ).toEqual(before);
      await operate('DISPATCH').expect(201);
      await operate('ARRIVE').expect(201);
      const receive = { scanType: 'RECEIPT', shipmentId };
      await scan(batch.value, { ...receive, locationId: fixture.location.id })
        .expect(201)
        .expect(({ body }) => expect(body.reasonCode).toBe('WRONG_LOCATION'));
      await scan(source.value, {
        ...receive,
        locationId: fixture.destination.id,
      })
        .expect(201)
        .expect(({ body }) => expect(body.reasonCode).toBe('CONTEXT_VALID'));
      const requestKey = randomUUID();
      const receipt = {
        requestKey,
        usableQuantity: '4',
        damagedQuantity: '1',
        notes: 'QA partial physical receipt',
      };
      await post(url + '/receipts', receipt).expect(201);
      await post(url + '/receipts', receipt).expect(201);
      const dest = await db.inventoryStock.findUniqueOrThrow({
        where: {
          batchId_locationId: {
            batchId: stock.batchId,
            locationId: fixture.destination.id,
          },
        },
      });
      const destCode = await make(dest.id, 'STOCK');
      expect(destCode.value).not.toBe(source.value);
      expect(destCode.targetId).toBe(dest.id);
      await get(passport('BATCH', stock.batchId))
        .expect(200)
        .expect(({ body }) => {
          expect(body.stocks).toHaveLength(2);
          expect(body.totals).toMatchObject({
            physical: '97',
            usable: '96',
            damaged: '1',
          });
          expect(body.shipments[0]).toMatchObject({
            planned: '8',
            dispatched: '8',
            inTransit: '3',
            damagedReceived: '1',
          });
        });
      await get(passport('BATCH', stock.batchId), 'other-site')
        .expect(200)
        .expect(({ body }) => {
          expect(body.stocks).toHaveLength(1);
          expect(body.totals).toMatchObject({
            physical: '5',
            usable: '4',
            damaged: '1',
          });
          expect(body.shipments).toEqual([]);
          expect(body.damage).toEqual([
            expect.objectContaining({
              reportedQuantity: '1',
              reason: 'TRANSPORT_DAMAGE',
            }),
          ]);
        });
      await get(passport('BATCH', stock.batchId) + '?category=custody')
        .expect(200)
        .expect(({ body }) => {
          expect(
            body.timeline.items.map((row: { type: string }) => row.type),
          ).toEqual(
            expect.arrayContaining(['TRANSFER_DISPATCHED', 'TRANSFER_RECEIPT']),
          );
        });
      const dash = await get(base + '/dashboard').expect(200);
      expect(dash.body.batches.total).toBeGreaterThanOrEqual(3);
      expect(dash.body.alerts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: 'WRONG_BATCH', severity: 'REVIEW' }),
        ]),
      );
      expect(dash.body.recent).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            result: 'SUCCESS',
            operationId: shipmentId,
          }),
        ]),
      );
      expect(
        await db.transferReceipt.count({ where: { transferId: shipmentId } }),
      ).toBe(1);
    }, 35000);

    it('uses scan thresholds, scope, and one in-app notification per repeated alert', async () => {
      const stock = fixture.stock[2];
      const { id, value } = await make(stock.id, 'STOCK');
      await post(base + '/codes/' + id + '/revoke', {
        reason: 'Replace label after repeated use',
      }).expect(201);
      const alerts = async () =>
        (await get(base + '/dashboard').expect(200)).body.alerts as {
          id: string;
          type: string;
          count: number;
        }[];
      const isRevoked = (row: { id: string; type: string }) =>
        row.type === 'REVOKED' && row.id.includes(id);
      const recentNotices = async () =>
        (
          (await get('/notifications').expect(200)).body.items as {
            eventType: string;
          }[]
        ).filter((row) => row.eventType === 'TRACEABILITY_REVIEW').length;
      const before = await recentNotices();
      const revoked = revokedThreshold();
      for (let count = 1; count < revoked; count++)
        await scan(value).expect(201);
      expect((await alerts()).some(isRevoked)).toBe(false);
      await scan(value).expect(201);
      await scan(value).expect(201);
      expect((await alerts()).find(isRevoked)).toMatchObject({
        count: revoked + 1,
      });
      expect(await recentNotices()).toBe(before + 1);
      for (let count = 0; count <= invalidThreshold(); count++)
        await scan(encodeIdentifier(), {}, 'observer').expect(201);
      expect(
        (await alerts()).find((row) => row.type === 'UNRESOLVED'),
      ).toMatchObject({ count: invalidThreshold() + 1 });
      expect(await recentNotices()).toBe(before + 2);
      await get(base + '/dashboard', 'other-site')
        .expect(200)
        .expect(({ body }) => expect(body.alerts).toEqual([]));
    }, 35000);
  },
);
