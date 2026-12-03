import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import * as audit from '../src/projects/project-audit.js';
import {
  createApprovalFixture,
  removeApprovalFixture,
  type ApprovalFixture,
} from './approval-fixture.js';
import { verifyInventoryTestUrl } from './inventory-fixture.js';

const dbSuite =
  process.env.RUN_DB_INTEGRATION === '1' ? describe : describe.skip;

dbSuite('Dynamic approvals over HTTP and PostgreSQL', () => {
  let app: INestApplication<App>;
  let db: PrismaService;
  let f: ApprovalFixture;
  let activeWorkflowId: string | undefined;
  let immediateInput: ReturnType<typeof adjustment>;
  let immediateMovementId: string;
  type Role = keyof ApprovalFixture['actors'];
  const tokens = new Map<string, string>();
  const api = () => request(app.getHttpServer());
  const bearer = (role: Role) => 'Bearer ' + tokens.get(role);
  const get = (path: string, role: Role = 'admin') =>
    api().get(path).set('Authorization', bearer(role));
  const post = (path: string, body: object, role: Role = 'admin') =>
    api().post(path).set('Authorization', bearer(role)).send(body);
  const definition = () => ({ companyId: f.companyA.id, ...f.definition });
  const adjustment = (
    stockId = f.warehouseStock.id,
    reason = 'Survey correction',
  ) => ({
    inventoryStockId: stockId,
    requestKey: randomUUID(),
    movementType: 'ADJUSTMENT',
    quantity: '0.500',
    direction: 'increase',
    condition: 'damaged',
    reason,
  });
  const move = (body = adjustment(), role: Role = 'requester') =>
    post('/stock-movements', body, role);
  const balance = async (stockId = f.warehouseStock.id) => {
    const stock = await db.inventoryStock.findUniqueOrThrow({
      where: { id: stockId },
      omit: { balanceRevision: false },
    });
    return [
      stock.usableQuantity.toString(),
      stock.damagedQuantity.toString(),
      stock.balanceRevision,
    ];
  };
  const detail = async (id: string, role: Role = 'admin') =>
    (await get(`/approvals/requests/${id}`, role).expect(200)).body;
  const decision = (
    id: string,
    stepId: string,
    role: Role,
    outcome = 'APPROVED',
    reason?: string,
  ) =>
    post(
      `/approvals/requests/${id}/decisions`,
      { stepId, decision: outcome, reason },
      role,
    );
  const cancel = (id: string, role: Role = 'requester') =>
    post(
      `/approvals/requests/${id}/cancel`,
      { reason: 'Operation no longer needed' },
      role,
    );
  const skip = (id: string, stepId: string) =>
    post(`/approvals/requests/${id}/skip`, {
      stepId,
      reason: 'Supervisor review waived by administrator',
    });
  const closure = async (projectId: string) =>
    (await get(`/projects/${projectId}/closure`).expect(200)).body.checks.find(
      (check: { id: string }) => check.id === 'approvals',
    );

  async function configure(steps = f.definition.steps) {
    if (activeWorkflowId)
      await post(
        `/approvals/workflows/${activeWorkflowId}/deactivate`,
        {},
      ).expect(201);
    const created = await post('/approvals/workflows', {
      ...definition(),
      steps,
    }).expect(201);
    activeWorkflowId = created.body.id;
    await post(`/approvals/workflows/${activeWorkflowId}/activate`, {}).expect(
      201,
    );
    return activeWorkflowId as string;
  }

  async function single() {
    return configure([{ ...f.definition.steps[0], minimumApprovals: 1 }]);
  }

  beforeAll(async () => {
    verifyInventoryTestUrl(process.env.DATABASE_URL);
    app = (
      await Test.createTestingModule({ imports: [AppModule] }).compile()
    ).createNestApplication({ logger: false });
    await app.init();
    db = app.get(PrismaService);
    const password = randomUUID();
    f = await createApprovalFixture(db, password);
    for (const [role, actor] of Object.entries(f.actors)) {
      const login = await api()
        .post('/auth/login')
        .send({ email: actor.user.email, password })
        .expect(201);
      tokens.set(role, login.body.accessToken as string);
    }
  }, 45000);

  afterAll(async () => {
    if (f) await removeApprovalFixture(db, f);
    if (app) await app.close();
  }, 45000);

  it('preserves immediate adjustment and receipt/issue responses in a company without an active workflow', async () => {
    immediateInput = adjustment();
    immediateMovementId = (await move(immediateInput).expect(201)).body.id;
    const body = adjustment(f.foreignStock.id);
    const immediate = await move(body, 'foreign').expect(201);
    expect(immediate.body).toMatchObject({
      movementType: 'ADJUSTMENT',
      quantity: '0.5',
    });
    expect(
      await move(body, 'foreign')
        .expect(201)
        .then((result) => result.body.id),
    ).toBe(immediate.body.id);
    const movement = (movementType: 'RECEIPT' | 'ISSUE') =>
      post(
        '/stock-movements',
        {
          inventoryStockId: f.foreignStock.id,
          movementType,
          requestKey: randomUUID(),
          quantity: '1',
        },
        'foreign',
      );
    await movement('RECEIPT').expect(201);
    await movement('ISSUE').expect(201);
  });

  it('validates definitions and enforces company authorization and one concurrent activation', async () => {
    const context = await get('/approvals/context').expect(200);
    expect(context.body.companies).toEqual([
      expect.objectContaining({ id: f.companyA.id, canManage: true }),
    ]);
    for (const invalid of [
      { minimumApprovals: 0 },
      { isRequired: 'yes' },
      { stepOrder: 4 },
      { requiredPermissionId: randomUUID() },
    ]) {
      await post('/approvals/workflows', {
        ...definition(),
        steps: [{ ...f.definition.steps[0], ...invalid }],
      }).expect(400);
    }
    const draft = await post('/approvals/workflows', {
      ...definition(),
      steps: [],
    }).expect(201);
    await post(`/approvals/workflows/${draft.body.id}/activate`, {}).expect(
      409,
    );
    await post('/approvals/workflows', definition(), 'wrongSite').expect(403);
    const outside = await get('/approvals/workflows', 'foreign')
      .query({ companyId: f.companyA.id })
      .expect(200);
    expect(outside.body.total).toBe(0);
    const first = await post('/approvals/workflows', definition()).expect(201);
    const second = await post('/approvals/workflows', {
      ...definition(),
      name: 'Second workflow',
    }).expect(201);
    await get(`/approvals/workflows/${first.body.id}`, 'foreign').expect(404);
    const idList = [first.body.id as string, second.body.id as string];
    const responses = await Promise.all(
      idList.map((id) => post(`/approvals/workflows/${id}/activate`, {})),
    );
    expect(responses.map(({ status }) => status).sort((a, b) => a - b)).toEqual(
      [201, 409],
    );
    activeWorkflowId =
      idList[responses.findIndex(({ status }) => status === 201)];
    const details = await get(
      `/approvals/workflows/${activeWorkflowId}`,
    ).expect(200);
    expect(details.body.warnings[0]).toMatchObject({
      candidates: 4,
      minimumApprovals: 2,
    });
  });

  it('stages once, scopes the inbox, preserves versions, and executes a multi-step adjustment once', async () => {
    expect((await move(immediateInput).expect(201)).body.id).toBe(
      immediateMovementId,
    );
    const before = await balance();
    const input = adjustment();
    const requests = await Promise.all([
      move(input),
      move({ ...input, quantity: '0.5' }),
    ]);
    expect(requests.map(({ status }) => status)).toEqual([201, 201]);
    const id = requests[0].body.approvalRequestId as string;
    expect(requests[1].body).toEqual(requests[0].body);
    expect(requests[0].body).toMatchObject({
      outcome: 'APPROVAL_REQUEST',
      status: 'PENDING',
      executionStatus: 'PENDING',
    });
    expect(await balance()).toEqual(before);
    const stockPath = `/inventory/stock/${f.warehouseStock.id}`;
    const requesterStock = await get(stockPath, 'requester').expect(200);
    expect(requesterStock.body.pendingAdjustments).toEqual([
      expect.objectContaining({ approvalRequestId: id }),
    ]);
    expect((await get(stockPath).expect(200)).body.pendingAdjustments).toEqual(
      [],
    );
    expect(
      await db.stockMovement.count({ where: { requestKey: input.requestKey } }),
    ).toBe(0);
    await move({ ...input, quantity: '0.75' }).expect(409);
    expect((await closure(f.tower.id)).count).toBe(1);
    expect((await closure(f.civic.id)).count).toBe(0);
    const pending = await detail(id, 'requester');
    const [first, second] = pending.stages;
    expect([first.status, second.status]).toEqual(['ACTIVE', 'WAITING']);
    expect(pending.capabilities.canDecide).toBe(false);
    expect(
      (await get('/approvals/inbox', 'firstApprover').expect(200)).body.total,
    ).toBe(1);
    expect(
      (await get('/approvals/history', 'wrongSite').expect(200)).body.total,
    ).toBe(0);
    await get(`/approvals/requests/${id}`, 'wrongSite').expect(404);
    await decision(id, first.id, 'foreign').expect(404);
    await decision(id, first.id, 'requester').expect(403);
    await decision(id, second.id, 'secondApprover').expect(409);
    await skip(id, first.id).expect(409);

    const next = await post(
      `/approvals/workflows/${activeWorkflowId}/versions`,
      {
        ...f.definition,
        name: 'New configuration',
        steps: [
          { ...f.definition.steps[0], name: 'New step', minimumApprovals: 1 },
        ],
      },
    ).expect(201);
    await post(
      `/approvals/workflows/${activeWorkflowId}/deactivate`,
      {},
    ).expect(201);
    await post(`/approvals/workflows/${next.body.id}/activate`, {}).expect(201);
    activeWorkflowId = next.body.id;
    await move(input)
      .expect(201)
      .then((retry) => expect(retry.body.approvalRequestId).toBe(id));
    const historical = await detail(id);
    expect(historical.workflow.version).toBe(1);
    expect(
      historical.stages.map(
        (stage: { name: string; requiredApprovals: number }) => [
          stage.name,
          stage.requiredApprovals,
        ],
      ),
    ).toEqual([
      ['Inventory review', 2],
      ['Supervisor review', 1],
    ]);

    const firstVotes = await Promise.all([
      decision(id, first.id, 'firstApprover'),
      decision(id, first.id, 'firstApprover'),
    ]);
    expect(
      firstVotes.map(({ status }) => status).sort((a, b) => a - b),
    ).toEqual([201, 409]);
    expect((await detail(id)).stages[0].approvedCount).toBe(1);
    await decision(id, first.id, 'secondApprover').expect(201);
    expect((await detail(id)).currentStepOrder).toBe(2);
    const final = await Promise.all([
      decision(id, second.id, 'secondApprover'),
      decision(id, second.id, 'secondApprover'),
    ]);
    expect(final.map(({ status }) => status).sort((a, b) => a - b)).toEqual([
      201, 409,
    ]);
    expect(
      final.find(({ status }) => status === 201)?.body.executionStatus,
    ).toBe('EXECUTED');
    const after = await detail(id);
    expect(after).toMatchObject({
      status: 'APPROVED',
      currentStepOrder: null,
      executionStatus: 'EXECUTED',
    });
    expect(after.operation.movementIds).toHaveLength(1);
    const records = await db.auditLog.findMany({
      where: { companyId: f.companyA.id, entityId: id },
    });
    expect(records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'APPROVAL_REQUEST_SUBMITTED',
          actorUserId: f.actors.requester.user.id,
        }),
        expect.objectContaining({
          action: 'APPROVAL_EXECUTION_EXECUTED',
          actorUserId: f.actors.secondApprover.user.id,
        }),
      ]),
    );
    expect((await balance())[2]).toBe((before[2] as bigint) + 1n);
    expect(
      await db.stockMovement.count({ where: { requestKey: input.requestKey } }),
    ).toBe(1);
    expect((await closure(f.tower.id)).count).toBe(0);
    expect((await move(input).expect(201)).body.executionStatus).toBe(
      'EXECUTED',
    );
    await cancel(id).expect(409);
  });

  it('counts concurrent distinct decisions without losing votes', async () => {
    await configure();
    const id = (await move().expect(201)).body.approvalRequestId as string;
    const [required, optional] = (await detail(id)).stages;
    const votes = await Promise.all([
      decision(id, required.id, 'firstApprover'),
      decision(id, required.id, 'secondApprover'),
    ]);
    expect(votes.map(({ status }) => status)).toEqual([201, 201]);
    expect((await detail(id)).stages[0]).toMatchObject({
      approvedCount: 2,
      status: 'APPROVED',
    });
    await skip(id, optional.id).expect(201);
  });

  it('allows optional skipping and closes without stock effects on rejection or cancellation', async () => {
    await configure([
      { ...f.definition.steps[0], minimumApprovals: 1 },
      f.definition.steps[1],
    ]);
    const before = await balance();
    const rejected = (await move().expect(201)).body
      .approvalRequestId as string;
    const first = (await detail(rejected)).stages[0].id as string;
    await decision(rejected, first, 'firstApprover', 'REJECTED', '   ').expect(
      400,
    );
    await decision(
      rejected,
      first,
      'firstApprover',
      'REJECTED',
      'Count was not independently verified',
    ).expect(201);
    expect((await detail(rejected)).status).toBe('REJECTED');
    const cancelled = (await move().expect(201)).body
      .approvalRequestId as string;
    await post(
      `/approvals/requests/${cancelled}/cancel`,
      { reason: ' ' },
      'requester',
    ).expect(400);
    await cancel(cancelled).expect(201);
    expect((await detail(cancelled)).status).toBe('CANCELLED');
    expect(await balance()).toEqual(before);
    expect((await closure(f.tower.id)).count).toBe(0);
    const skipped = (await move().expect(201)).body.approvalRequestId as string;
    const [required, optional] = (await detail(skipped)).stages;
    await decision(skipped, required.id, 'firstApprover').expect(201);
    expect(
      (await skip(skipped, optional.id).expect(201)).body.executionStatus,
    ).toBe('EXECUTED');
    expect((await detail(skipped)).stages[1]).toMatchObject({
      status: 'SKIPPED',
      resolutionReason: expect.any(String),
    });
  });

  it('revalidates approval and requester authority from current assignments', async () => {
    await single();
    const id = (await move().expect(201)).body.approvalRequestId as string;
    const step = (await detail(id)).stages[0].id as string;
    const approver = f.actors.firstApprover.assignment.id;
    await db.roleAssignment.update({
      where: { id: approver },
      data: { expiresAt: new Date(0) },
    });
    try {
      expect(
        (await get('/approvals/inbox', 'firstApprover').expect(200)).body.total,
      ).toBe(0);
      await decision(id, step, 'firstApprover').expect(404);
    } finally {
      await db.roleAssignment.update({
        where: { id: approver },
        data: { expiresAt: null },
      });
    }
    const before = await balance();
    const requester = f.actors.requester.assignment.id;
    await db.roleAssignment.update({
      where: { id: requester },
      data: { isActive: false },
    });
    try {
      const result = await decision(id, step, 'firstApprover').expect(201);
      expect(result.body).toMatchObject({
        status: 'APPROVED',
        executionStatus: 'BLOCKED',
        failureReason: expect.stringMatching(/authorization/),
      });
      expect(await balance()).toEqual(before);
    } finally {
      await db.roleAssignment.update({
        where: { id: requester },
        data: { isActive: true },
      });
    }
  });

  it('blocks stale revisions, changed commitments, and ineligible locations or projects', async () => {
    await single();
    const direct = adjustment();
    const stale = (await move(direct).expect(201)).body
      .approvalRequestId as string;
    const staleStep = (await detail(stale)).stages[0].id as string;
    // Receipt and issue remain immediate even with an active adjustment workflow.
    for (const movementType of ['RECEIPT', 'ISSUE']) {
      const result = await post(
        '/stock-movements',
        {
          inventoryStockId: f.warehouseStock.id,
          movementType,
          requestKey: randomUUID(),
          quantity: '1',
        },
        'requester',
      ).expect(201);
      expect(result.body.movementType).toBe(movementType);
    }
    expect(
      (await decision(stale, staleStep, 'firstApprover').expect(201)).body,
    ).toMatchObject({
      executionStatus: 'BLOCKED',
      failureReason: expect.stringMatching(/Stock changed/),
    });

    const decrease = {
      ...adjustment(),
      direction: 'decrease',
      condition: 'usable',
      quantity: '6',
    };
    const unsafe = (await move(decrease).expect(201)).body
      .approvalRequestId as string;
    const unsafeStep = (await detail(unsafe)).stages[0].id as string;
    const allocation = await db.projectAllocation.create({
      data: {
        inventoryStockId: f.warehouseStock.id,
        projectId: f.tower.id,
        quantity: '2',
      },
    });
    expect(
      (await decision(unsafe, unsafeStep, 'firstApprover').expect(201)).body,
    ).toMatchObject({
      executionStatus: 'BLOCKED',
      failureReason: expect.stringMatching(/Commitments/),
    });
    await db.projectAllocation.delete({ where: { id: allocation.id } });

    for (const restriction of ['location', 'project']) {
      const blocked = (await move().expect(201)).body
        .approvalRequestId as string;
      const step = (await detail(blocked)).stages[0].id as string;
      if (restriction === 'location')
        await db.inventoryLocation.update({
          where: { id: f.projectWarehouse.id },
          data: { isActive: false },
        });
      else
        await db.project.update({
          where: { id: f.tower.id },
          data: { status: 'ON_HOLD' },
        });
      try {
        expect(
          (await decision(blocked, step, 'firstApprover').expect(201)).body
            .executionStatus,
        ).toBe('BLOCKED');
        expect((await detail(blocked)).operation.movementIds).toEqual([]);
      } finally {
        if (restriction === 'location')
          await db.inventoryLocation.update({
            where: { id: f.projectWarehouse.id },
            data: { isActive: true },
          });
        else
          await db.project.update({
            where: { id: f.tower.id },
            data: { status: 'ACTIVE' },
          });
      }
    }
    expect(
      await db.stockMovement.count({
        where: { requestKey: direct.requestKey },
      }),
    ).toBe(0);
    expect((await closure(f.tower.id)).count).toBe(0);
  });

  it('gates inspection APPLY, blocks parallel and alternate resolutions, and writes only after approval', async () => {
    await single();
    const current = await balance();
    const count = await post(
      '/inventory/inspections',
      {
        stockId: f.warehouseStock.id,
        requestKey: randomUUID(),
        observed: {
          usableQuantity: '6',
          quarantinedQuantity: '1',
          damagedQuantity: String(current[1]),
        },
      },
      'requester',
    ).expect(201);
    const path = `/inventory/inspections/${count.body.id}/review`;
    const apply = {
      decision: 'APPLY',
      reason: 'Count verified',
      requestKey: randomUUID(),
    };
    const submissions = [apply, { ...apply, requestKey: randomUUID() }];
    const responses = await Promise.all(
      submissions.map((body) => post(path, body, 'requester')),
    );
    expect(responses.map(({ status }) => status).sort((a, b) => a - b)).toEqual(
      [201, 409],
    );
    const winner = responses.findIndex(({ status }) => status === 201);
    const approvalId = responses[winner].body.approvalRequestId as string;
    const submitted = submissions[winner];
    expect(await balance()).toEqual(current);
    expect(
      await db.stockMovement.count({ where: { referenceId: count.body.id } }),
    ).toBe(0);
    expect((await closure(f.tower.id)).count).toBe(1);
    expect(
      await db.inventoryInspection.findUnique({ where: { id: count.body.id } }),
    ).toMatchObject({ status: 'REQUIRES_REVIEW', resolution: null });
    await post(
      path,
      { decision: 'DISMISS', reason: 'Attempt alternate path' },
      'requester',
    ).expect(409);
    const history = await get('/inventory/inspections', 'requester')
      .query({ stockId: f.warehouseStock.id })
      .expect(200);
    expect(history.body.items[0]).toMatchObject({
      reconciliationPending: true,
      approvalRequestId: approvalId,
    });
    await post(
      `/approvals/workflows/${activeWorkflowId}/deactivate`,
      {},
    ).expect(201);
    activeWorkflowId = undefined;
    await post(
      path,
      { ...apply, requestKey: randomUUID() },
      'requester',
    ).expect(409);
    const step = (await detail(approvalId)).stages[0].id as string;
    expect(
      (await decision(approvalId, step, 'firstApprover').expect(201)).body
        .executionStatus,
    ).toBe('EXECUTED');
    const completed = await detail(approvalId, 'requester');
    expect(completed.operation.movementIds).toHaveLength(2);
    expect(
      await db.inventoryInspection.findUnique({ where: { id: count.body.id } }),
    ).toMatchObject({
      status: 'COMPLETED',
      resolution: 'APPLIED',
      reviewedById: f.actors.requester.user.id,
    });
    expect(
      (await post(path, submitted, 'requester').expect(201)).body,
    ).toMatchObject({
      approvalRequestId: approvalId,
      executionStatus: 'EXECUTED',
    });
    await post(
      path,
      { ...submitted, reason: 'Different count rationale' },
      'requester',
    ).expect(409);
    expect((await closure(f.tower.id)).count).toBe(0);
  });

  it('keeps approved operations awaiting execution visible to project closure', async () => {
    await single();
    const id = (await move().expect(201)).body.approvalRequestId as string;
    // Model an unresolved executable state from a future asynchronous adapter.
    await db.approvalRequest.update({
      where: { id },
      data: { status: 'APPROVED', currentStepOrder: null },
    });
    expect((await closure(f.tower.id)).count).toBe(1);
    await db.approvalRequest.update({
      where: { id },
      data: { status: 'PENDING', currentStepOrder: 1 },
    });
    await cancel(id).expect(201);
    expect((await closure(f.tower.id)).count).toBe(0);
  });

  it('rolls back failed required audits and retries final execution safely', async () => {
    await single();
    const initial = await balance();
    const original = audit.auditProject;
    const auditMock = vi.spyOn(audit, 'auditProject');
    try {
      auditMock.mockImplementation((tx, entry) => {
        if (entry.action === 'APPROVAL_REQUEST_SUBMITTED')
          throw new Error('Audit unavailable');
        return original(tx, entry);
      });
      const input = adjustment();
      await move(input).expect(500);
      expect(
        await db.stockAdjustmentRequest.count({
          where: { requestKey: input.requestKey },
        }),
      ).toBe(0);
      auditMock.mockImplementation(original);
      const id = (await move(input).expect(201)).body
        .approvalRequestId as string;
      const step = (await detail(id)).stages[0].id as string;
      auditMock.mockImplementation((tx, entry) => {
        if (entry.action === 'APPROVAL_EXECUTION_EXECUTED')
          throw new Error('Audit unavailable');
        return original(tx, entry);
      });
      await decision(id, step, 'firstApprover').expect(500);
      expect(await balance()).toEqual(initial);
      expect((await detail(id)).stages[0].decisions).toEqual([]);
      expect(
        await db.stockMovement.count({
          where: { requestKey: input.requestKey },
        }),
      ).toBe(0);
      auditMock.mockImplementation(original);
      await decision(id, step, 'firstApprover').expect(201);
      expect(
        await db.stockMovement.count({
          where: { requestKey: input.requestKey },
        }),
      ).toBe(1);
    } finally {
      auditMock.mockRestore();
    }
  });

  it('serializes project closure with approval submission', async () => {
    await single();
    const stock = f.todayStock.id;
    await db.inventoryStock.update({
      where: { id: stock },
      data: { usableQuantity: '0' },
    });
    const path = `/projects/${f.civic.id}`;
    const close = () =>
      post(`${path}/transitions`, {
        status: 'COMPLETED',
        reason: 'Close independent project',
        externalObligationsAcknowledged: true,
      });
    const [submitted, closed] = await Promise.all([
      move(adjustment(stock), 'admin'),
      close(),
    ]);
    expect([submitted.status, closed.status].sort((a, b) => a - b)).toEqual([
      201, 409,
    ]);
    if (submitted.status === 201) {
      expect((await closure(f.civic.id)).count).toBe(1);
      await cancel(submitted.body.approvalRequestId as string, 'admin').expect(
        201,
      );
      await close().expect(201);
    }
    expect((await closure(f.civic.id)).count).toBe(0);
  });
});
