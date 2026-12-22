import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDamageFixture,
  damageFixtureClient,
} from '../prisma/damage-fixture.js';
import { AppModule } from '../src/app.module.js';
import { evaluateOptions } from '../src/damage-waste/damage-rules.js';
import { quantity as decimalQuantity } from '../src/inventory/inventory-quantities.js';
import { requireQaDatabaseUrl } from './qa-database-safety.js';

function validImage(width = 1) {
  function chunk(type: string, content: Buffer) {
    const bytes = Buffer.alloc(content.length + 12);
    bytes.writeUInt32BE(content.length);
    bytes.write(type, 4, 'ascii');
    content.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('tEXt', Buffer.from('Comment\0Isolated QA synthetic image')),
    chunk('IDAT', deflateSync(Buffer.from([0, 90, 120, 130]))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
type Detail = {
  id: string;
  status: string;
  remaining: string;
  assessments: {
    id: string;
    condition: string;
    available: string;
    eligibleOptions: string[];
    materialRecoverys: { id: string; status: string }[];
    wasteRecords: {
      id: string;
      status: string;
      approvalRequest: { id: string };
    }[];
  }[];
  evidence: { id: string; filename: string }[];
};

describe.skipIf(process.env.RUN_DB_INTEGRATION !== '1')(
  'Damage & Waste HTTP with isolated PostgreSQL',
  () => {
    let app: INestApplication;
    let db: ReturnType<typeof damageFixtureClient>;
    let seed: Awaited<ReturnType<typeof createDamageFixture>>;
    const tokens = new Map<string, string>();
    const base = '/damage-waste';
    const headers = (role: string) => ({
      Authorization: 'Bearer ' + (tokens.get(role) ?? ''),
    });
    const post = (route: string, body: object, role = 'operator') =>
      request(app.getHttpServer()).post(route).set(headers(role)).send(body);
    const get = (route: string, role = 'operator') =>
      request(app.getHttpServer()).get(route).set(headers(role));
    const reportPath = (id: string) => base + '/reports/' + id;
    const report = (
      stockId: string,
      quantity: string,
      extra: object = {},
      role = 'operator',
    ) =>
      post(
        base + '/reports',
        {
          stockId,
          quantity,
          source: 'USABLE',
          reason: 'STORAGE_DAMAGE',
          description: 'Isolated QA sample for physical stock verification',
          requestKey: randomUUID(),
          ...extra,
        },
        role,
      );
    const act = (
      id: string,
      action: string,
      values: object = {},
      role = 'operator',
    ) =>
      post(
        reportPath(id) + '/actions',
        { action, requestKey: randomUUID(), ...values },
        role,
      );
    const upload = (
      id: string,
      stage: string,
      op?: string,
      role = 'operator',
      content = validImage(),
      name = 'synthetic-qa.png',
      type = 'image/png',
    ) => {
      const test = request(app.getHttpServer())
        .post(reportPath(id) + '/evidence')
        .set(headers(role))
        .field('stage', stage)
        .field('requestKey', randomUUID());
      if (op) test.field('operationId', op);
      return test.attach('file', content, {
        filename: name,
        contentType: type,
      });
    };
    async function balances(id: string) {
      const row = await db.inventoryStock.findUniqueOrThrow({ where: { id } });
      return [
        row.usableQuantity,
        row.quarantinedQuantity,
        row.damagedQuantity,
      ].map((value) => value.toString());
    }
    const assessment = (
      id: string,
      condition: string,
      quantity: string,
      operations: string[],
      extra = {},
    ) =>
      act(
        id,
        'ASSESS',
        {
          condition,
          quantity,
          operations,
          findings: 'Physical assessment by QA technical role',
          ...extra,
        },
        'technician',
      );
    const approval = async (
      id: string,
      decision: string,
      role = 'approver',
    ) => {
      const result = await get('/approvals/requests/' + id, 'approver').expect(
        200,
      );
      const step = result.body.stages.find(
        (row: { status: string }) => row.status === 'ACTIVE',
      );
      return post(
        '/approvals/requests/' + id + '/decisions',
        {
          stepId: step.id,
          decision,
          reason: 'QA handling validation',
        },
        role,
      ).expect(201);
    };

    beforeAll(async () => {
      const database = new URL(requireQaDatabaseUrl()).pathname.slice(1);
      db = damageFixtureClient(database);
      seed = await createDamageFixture(db, database);
      const mod = await Test.createTestingModule({
        imports: [AppModule],
      }).compile();
      app = mod.createNestApplication();
      await app.init();
      for (const user of seed.users) {
        const result = await request(app.getHttpServer())
          .post('/auth/login')
          .send({ email: user.email, password: user.password })
          .expect(201);
        tokens.set(user.role, result.body.accessToken as string);
      }
    }, 30000);

    afterAll(async () => {
      await app?.close();
      await db?.$disconnect();
    });

    it('quarantines partial stock, enforces roles and evidence boundaries, and resolves the 100 kg scenario exactly once', async () => {
      const stock = seed.stock[0];
      await get(base, 'restricted').expect(403);
      await report(stock.id, '20', {}, 'observer').expect(403);
      await report(stock.id, '20', {}, 'other-site').expect(404);
      const key = randomUUID();
      const created = (
        await report(stock.id, '20', { requestKey: key }).expect(201)
      ).body as Detail;
      const id = created.id;
      await report(stock.id, '20', { requestKey: key }).expect(201);
      await report(stock.id, '21', { requestKey: key }).expect(409);
      await get(reportPath(id), 'outside-company').expect(404);
      await get(reportPath(id), 'other-site').expect(404);
      await get(reportPath(randomUUID())).expect(404);
      await act(id, 'START_INSPECTION').expect(403);
      expect(await balances(stock.id)).toEqual(['80', '20', '0']);
      await report(stock.id, '1', { source: 'QUARANTINED' }).expect(409);
      const protectedEvent = await db.damageEvent.findFirstOrThrow({
        where: { reportId: id, type: 'QUARANTINED' },
      });
      expect(protectedEvent.quantity?.toString()).toBe('20');
      await expect(
        db.inventoryStock.update({
          where: { id: stock.id },
          data: { quarantinedQuantity: 19 },
        }),
      ).rejects.toThrow();
      expect(await balances(stock.id)).toEqual(['80', '20', '0']);

      await upload(
        id,
        'INITIAL',
        undefined,
        'operator',
        Buffer.from('wrong'),
      ).expect(400);
      await upload(
        id,
        'INITIAL',
        undefined,
        'operator',
        validImage(),
        'unsupported.jpg',
        'image/jpeg',
      ).expect(400);
      await upload(
        id,
        'INITIAL',
        undefined,
        'operator',
        validImage(4097),
      ).expect(413);
      await upload(
        id,
        'INITIAL',
        undefined,
        'operator',
        Buffer.alloc(5 * 1024 * 1024 + 1),
      ).expect(413);
      expect(await db.damageEvidence.count({ where: { reportId: id } })).toBe(
        0,
      );
      const response = await upload(
        id,
        'INITIAL',
        undefined,
        'operator',
        validImage(),
        '../synthetic-qa.png',
      ).expect(201);
      const evidence = (response.body as Detail).evidence[0];
      expect(evidence.filename).toBe('synthetic-qa.png');
      const imageRoute = reportPath(id) + '/evidence/' + evidence.id;
      const fetched = await get(imageRoute)
        .expect(200)
        .expect('Content-Type', /image\/png/)
        .expect('Cache-Control', 'private, no-store');
      expect(
        Buffer.from(fetched.body as Buffer).includes(
          Buffer.from('Isolated QA'),
        ),
      ).toBe(false);
      await get(imageRoute, 'observer').expect(403);
      await get(imageRoute, 'outside-company').expect(404);
      await get(reportPath(id) + '/evidence/' + randomUUID()).expect(404);
      await get(reportPath(id) + '/evidence/%2e%2e%2fdata').expect(400);
      await upload(id, 'ASSESSMENT', randomUUID(), 'technician').expect(404);
      expect(
        await db.damageEvidenceImage.count({
          where: { evidence: { reportId: id } },
        }),
      ).toBe(1);

      await assessment(id, 'USABLE', '5', ['RETURN_TO_STOCK']).expect(409);
      await act(id, 'START_INSPECTION', {}, 'technician').expect(201);
      await assessment(id, 'USABLE', '5', ['RETURN_TO_STOCK'], {
        reuseCleared: true,
      }).expect(201);
      await assessment(
        id,
        'RECOVERABLE',
        '8',
        ['REPAIR', 'REPROCESS', 'RECYCLING', 'DISPOSAL'],
        {
          reuseCleared: true,
          restrictions:
            'Final technical verification required before return to stock.',
        },
      ).expect(201);
      await assessment(id, 'RECYCLABLE', '4', ['RECYCLING']).expect(201);
      const assessed = (
        await assessment(id, 'UNUSABLE', '3', ['DISPOSAL']).expect(201)
      ).body as Detail;
      expect(assessed.status).toBe('ASSESSED');
      await assessment(id, 'UNUSABLE', '1', ['DISPOSAL']).expect(409);
      await act(id, 'CANCEL_REPORT', { reason: 'Too late' }).expect(409);

      const recoverable = assessed.assessments.find(
        (row) => row.condition === 'RECOVERABLE',
      )!;
      expect(recoverable.eligibleOptions).toEqual([
        'REPAIR',
        'REPROCESS',
        'RECYCLING',
        'DISPOSAL',
      ]);
      const amount = decimalQuantity('8');
      const oldComparison = await db.damageDecisionRun.create({
        data: {
          assessmentId: recoverable.id,
          actorId: seed.users.find((user) => user.role === 'operator')!.id,
          quantity: amount,
          currency: 'ILS',
          inputs: {},
          result: evaluateOptions(amount, {}, (option) => {
            if (option === 'RECYCLING' || option === 'DISPOSAL') return null;
            return 'Restricted material requires the approved alternative application';
          }),
        },
      });
      const compareInput = {
        assessmentId: recoverable.id,
        quantity: '8',
        currency: 'ILS',
      };
      await act(id, 'PROPOSE_RECOVERY', {
        ...compareInput,
        type: 'REPAIR',
        decisionRunId: oldComparison.id,
      })
        .expect(409)
        .expect(({ body }) =>
          expect(body.message).toMatch(/fresh comparison/i),
        );
      const compared = await act(id, 'COMPARE', {
        ...compareInput,
        estimates: {},
      }).expect(201);
      const runs = compared.body.assessments.find(
        (row: { id: string }) => row.id === recoverable.id,
      ).decisionRuns;
      expect(runs[0]).toMatchObject({
        eligibilityCurrent: true,
        result: {
          options: expect.arrayContaining([
            expect.objectContaining({ option: 'REPAIR', excluded: null }),
            expect.objectContaining({ option: 'REPROCESS', excluded: null }),
          ]),
        },
      });
      expect(runs[1]).toMatchObject({
        id: oldComparison.id,
        eligibilityCurrent: false,
      });

      const recovery = async (
        item: Detail['assessments'][number],
        type: string,
        quantity: string,
      ) => {
        const beforeRecovery = await balances(stock.id);
        const proposed = (
          await act(id, 'PROPOSE_RECOVERY', {
            assessmentId: item.id,
            type,
            quantity,
            currency: 'ILS',
            estimatedCost: '2.25',
          }).expect(201)
        ).body as Detail;
        const op = proposed.assessments
          .find((row) => row.id === item.id)!
          .materialRecoverys.at(-1)!.id;
        await act(id, 'APPROVE_RECOVERY', { operationId: op }).expect(403);
        await act(id, 'COMPLETE_RECOVERY', { operationId: op }).expect(409);
        await act(
          id,
          'APPROVE_RECOVERY',
          { operationId: op },
          'approver',
        ).expect(201);
        await act(id, 'START_RECOVERY', { operationId: op }).expect(201);
        await act(id, 'COMPLETE_RECOVERY', {
          operationId: op,
          notes: 'Unverified attempt',
        }).expect(409);
        await act(id, 'VERIFY_RECOVERY', {
          operationId: op,
          quantity,
          verificationNotes: 'Operator cannot verify',
        }).expect(403);
        await act(
          id,
          'VERIFY_RECOVERY',
          { operationId: op, quantity, verificationNotes: 'QA check passed' },
          'technician',
        ).expect(409);
        await upload(id, 'VERIFICATION', op, 'technician').expect(201);
        await act(
          id,
          'VERIFY_RECOVERY',
          { operationId: op, quantity, verificationNotes: 'QA check passed' },
          'technician',
        ).expect(201);
        expect(await balances(stock.id)).toEqual(beforeRecovery);
        const races = await Promise.all(
          [1, 2].map(() =>
            act(id, 'COMPLETE_RECOVERY', {
              operationId: op,
              notes: 'Verified material returned',
            }),
          ),
        );
        expect(races.map((res) => res.status).sort((a, b) => a - b)).toEqual([
          201, 409,
        ]);
      };
      await recovery(
        assessed.assessments.find((row) => row.condition === 'USABLE')!,
        'RETURN_TO_STOCK',
        '5',
      );
      await recovery(recoverable, 'REPAIR', '4');
      await recovery(recoverable, 'REPROCESS', '4');
      expect(await balances(stock.id)).toEqual(['93', '7', '0']);

      for (const [condition, type, quantity] of [
        ['RECYCLABLE', 'RECYCLING', '4'],
        ['UNUSABLE', 'DISPOSAL', '3'],
      ]) {
        const item = assessed.assessments.find(
          (row) => row.condition === condition,
        )!;
        const response = await act(id, 'PROPOSE_WASTE', {
          assessmentId: item.id,
          type,
          quantity,
          currency: 'ILS',
          reason: 'Confirmed material condition',
        }).expect(201);
        const operation = (response.body as Detail).assessments
          .find((row) => row.id === item.id)!
          .wasteRecords.at(-1)!;
        await act(id, 'COMPLETE_WASTE', { operationId: operation.id }).expect(
          409,
        );
        await act(
          id,
          'COMPLETE_WASTE',
          { operationId: operation.id },
          'technician',
        ).expect(403);
        const prior = await balances(stock.id);
        await approval(operation.approvalRequest.id, 'APPROVED');
        expect(await balances(stock.id)).toEqual(prior);
        await upload(id, 'WASTE_COMPLETION', operation.id).expect(201);
        const completion = {
          operationId: operation.id,
          handlingDetails: 'Removed to a licensed QA handler',
          requestKey: randomUUID(),
        };
        await act(id, 'COMPLETE_WASTE', completion).expect(201);
        await act(id, 'COMPLETE_WASTE', completion).expect(201);
        expect(
          await db.stockMovement.count({
            where: { referenceId: operation.id, movementType: 'DISPOSAL' },
          }),
        ).toBe(1);
      }
      expect(await balances(stock.id)).toEqual(['93', '0', '0']);
      await get(reportPath(id))
        .expect(200)
        .expect((result) => {
          expect(result.body).toMatchObject({
            status: 'RESOLVED',
            remaining: '0',
            heldQuantity: '0',
          });
          expect(result.body.timeline.at(-1).type).toBe('RESOLVED');
        });
      expect(
        await db.notification.count({
          where: {
            resourceId: id,
            eventType: 'DAMAGE_RESOLVED',
            userId: seed.users.find((user) => user.role === 'operator')!.id,
          },
        }),
      ).toBe(1);
    }, 30000);

    it('reconciles reservation loss and keeps repeated alerts and stock reports scoped', async () => {
      const stock = seed.stock[1];
      const created = await report(stock.id, '30').expect(201);
      expect(created.body.impacts[0]).toMatchObject({
        quantity: '10',
        previousQuantity: '80',
        requestItemId: seed.item.id,
        canMatch: true,
      });
      expect(await balances(stock.id)).toEqual(['70', '30', '0']);
      const updated = await db.reservation.findUniqueOrThrow({
        where: { id: seed.reservation.id },
      });
      expect(updated.quantity.toString()).toBe('70');
      expect(
        await db.notification.count({
          where: {
            resourceId: seed.request.id,
            eventType: 'DAMAGE_RESERVATION',
          },
        }),
      ).toBeGreaterThan(0);
      const dashboard = await get(
        base + '?companyId=' + seed.company.id,
      ).expect(200);
      expect(
        dashboard.body.alerts.some(
          (alert: { type: string }) =>
            alert.type === 'Repeated location damage',
        ),
      ).toBe(true);
      const impact = (
        await get(reportPath(created.body.id), 'observer').expect(200)
      ).body.impacts[0];
      expect(impact.requestItemId).toBeNull();
      await get(
        base + '?companyId=' + seed.company.id,
        'outside-company',
      ).expect(403);
    });

    it('serializes claims on stock and shares remaining assessment quantity between competing operations', async () => {
      const stock = seed.stock[2];
      const claims = await Promise.all([
        report(stock.id, '60'),
        report(stock.id, '60'),
      ]);
      expect(
        claims.map((result) => result.status).sort((a, b) => a - b),
      ).toEqual([201, 409]);
      const id = (
        claims.find((result) => result.status === 201)!.body as Detail
      ).id;
      expect(await balances(stock.id)).toEqual(['40', '60', '0']);
      await act(id, 'START_INSPECTION', {}, 'technician').expect(201);
      const assessed = await assessment(
        id,
        'RECOVERABLE',
        '60',
        ['REPAIR', 'RECYCLING'],
        { reuseCleared: true },
      ).expect(201);
      const assessmentId = (assessed.body as Detail).assessments[0].id;
      const common = { assessmentId, quantity: '40', currency: 'ILS' };
      const compare = await act(id, 'COMPARE', {
        ...common,
        estimates: {
          REPAIR: { cost: '13', value: '40', quantity: '35' },
          RECYCLING: { cost: '5', value: '11', quantity: '40' },
        },
      }).expect(201);
      expect(
        compare.body.assessments[0].decisionRuns[0].result.recommended,
      ).toEqual(['REPAIR']);
      const proposals = await Promise.all([
        act(id, 'PROPOSE_RECOVERY', { ...common, type: 'REPAIR' }),
        act(id, 'PROPOSE_WASTE', {
          ...common,
          type: 'RECYCLING',
          reason: 'QA contention',
        }),
      ]);
      expect(
        proposals.map((result) => result.status).sort((a, b) => a - b),
      ).toEqual([201, 409]);
      expect(await balances(stock.id)).toEqual(['40', '60', '0']);
      await get(reportPath(id))
        .expect(200)
        .expect((result) =>
          expect(result.body.assessments[0].available).toBe('20'),
        );
    });

    it('releases rejected and cancelled waste allocations and protects partially verified restricted recovery', async () => {
      const stock = seed.stock[0];
      const before = await db.inventoryStock.findUniqueOrThrow({
        where: { id: stock.id },
      });
      const id = ((await report(stock.id, '10').expect(201)).body as Detail).id;
      await act(id, 'START_INSPECTION', {}, 'technician').expect(201);
      const assessed = await assessment(
        id,
        'RECOVERABLE',
        '10',
        ['ALTERNATIVE_USE', 'REPAIR', 'REPROCESS', 'RECYCLING'],
        {
          reuseCleared: true,
          restrictions: 'Non-structural use only',
          alternativeApplication: 'Temporary signage frame',
        },
      ).expect(201);
      const restricted = (assessed.body as Detail).assessments[0];
      const assessmentId = restricted.id;
      expect(restricted.eligibleOptions).toEqual([
        'ALTERNATIVE_USE',
        'RECYCLING',
      ]);
      const common = { assessmentId, quantity: '10', currency: 'ILS' };
      await act(id, 'PROPOSE_RECOVERY', { ...common, type: 'REPAIR' }).expect(
        409,
      );
      await act(id, 'PROPOSE_RECOVERY', {
        ...common,
        type: 'REPROCESS',
      }).expect(409);
      const compared = await act(id, 'COMPARE', {
        ...common,
        estimates: {},
      }).expect(201);
      expect(
        compared.body.assessments[0].decisionRuns[0].result.options,
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            option: 'REPAIR',
            excluded: expect.stringMatching(/restricted/i),
          }),
          expect.objectContaining({
            option: 'REPROCESS',
            excluded: expect.stringMatching(/restricted/i),
          }),
          expect.objectContaining({
            option: 'ALTERNATIVE_USE',
            excluded: null,
          }),
        ]),
      );
      const proposedWaste = async () => {
        const result = await act(id, 'PROPOSE_WASTE', {
          ...common,
          type: 'RECYCLING',
          reason: 'QA recycling option',
        }).expect(201);
        return (result.body as Detail).assessments[0].wasteRecords.find(
          (row) => row.status === 'PENDING_APPROVAL',
        )!;
      };
      const rejected = await proposedWaste();
      await approval(rejected.approvalRequest.id, 'REJECTED');
      const cancelled = await proposedWaste();
      await post(
        '/approvals/requests/' + cancelled.approvalRequest.id + '/cancel',
        { reason: 'Try restricted reuse first' },
      ).expect(201);
      const proposed = await act(id, 'PROPOSE_RECOVERY', {
        ...common,
        type: 'ALTERNATIVE_USE',
      }).expect(201);
      const operationId = (proposed.body as Detail).assessments[0]
        .materialRecoverys[0].id;
      await act(id, 'APPROVE_RECOVERY', { operationId }, 'approver').expect(
        201,
      );
      await act(id, 'START_RECOVERY', { operationId }).expect(201);
      await upload(id, 'VERIFICATION', operationId, 'technician').expect(201);
      await act(
        id,
        'VERIFY_RECOVERY',
        {
          operationId,
          quantity: '6',
          verificationNotes: 'Six kg meet the limited application',
        },
        'technician',
      ).expect(201);
      const complete = await act(id, 'COMPLETE_RECOVERY', {
        operationId,
        notes: 'Verified restricted portion secured',
      }).expect(201);
      expect(complete.body).toMatchObject({
        remaining: '4',
        heldQuantity: '10',
        status: 'ASSESSED',
        assessments: [{ available: '4' }],
      });
      expect(await balances(stock.id)).toEqual([
        before.usableQuantity.minus(10).toString(),
        before.quarantinedQuantity.plus(10).toString(),
        before.damagedQuantity.toString(),
      ]);
      expect(
        await db.stockMovement.count({ where: { referenceId: operationId } }),
      ).toBe(0);
    });

    it('keeps cancelled material quarantined and prevents new reports on a paused project', async () => {
      const stock = seed.stock[3];
      const created = await report(stock.id, '4').expect(201);
      const id = (created.body as Detail).id;
      await act(id, 'CANCEL_REPORT', {
        reason: 'Incorrect report; technical condition still unknown',
      }).expect(201);
      expect(await balances(stock.id)).toEqual(['36', '4', '0']);
      await report(stock.id, '4', { source: 'QUARANTINED' }).expect(201);
      await db.project.update({
        where: { id: seed.annexProject.id },
        data: { status: 'ON_HOLD' },
      });
      await report(stock.id, '1').expect(409);
    });

    it('rejects an unexpired match result built before stock was quarantined', async () => {
      const actor = seed.users.find((user) => user.role === 'operator')!.id;
      const request = await db.materialRequest.create({
        data: {
          companyId: seed.company.id,
          projectId: seed.annexProject.id,
          siteId: seed.annex.id,
          requestedById: actor,
          status: 'SUBMITTED',
          priority: 'NORMAL',
          materialRequestItems: {
            create: {
              materialId: seed.item.materialId,
              requestedQuantity: 10,
              unit: 'kg',
            },
          },
        },
        include: { materialRequestItems: true },
      });
      await db.project.update({
        where: { id: seed.annexProject.id },
        data: { status: 'ACTIVE' },
      });
      const item = request.materialRequestItems[0];
      const match = await post(
        '/material-matching/request-items/' + item.id + '/run',
        {},
      ).expect(201);
      const candidate = await db.matchCandidate.findFirstOrThrow({
        where: { matchResultId: match.body.id, proposedQuantity: { gt: 0 } },
        orderBy: { rank: 'asc' },
      });
      const source = await db.inventoryStock.findUniqueOrThrow({
        where: { id: candidate.inventoryStockId },
      });
      await report(source.id, source.usableQuantity.toString()).expect(201);
      await post(
        '/material-matching/results/' + match.body.id + '/confirm',
        {},
      ).expect(409);
      expect(
        await db.reservation.count({ where: { requestItemId: item.id } }),
      ).toBe(0);
    });
  },
);
