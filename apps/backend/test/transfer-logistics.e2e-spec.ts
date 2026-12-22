import { randomUUID } from 'node:crypto';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { App } from 'supertest/types';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { generateVAPIDKeys } from 'web-push';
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

dbSuite('Transfer logistics and notifications on PostgreSQL', () => {
  let app: INestApplication<App>;
  let db: PrismaService;
  let fixture: InventoryFixture;
  let materialId: string;
  let batchId: string;
  let stockId: string;
  let civicSite: string;
  let workflowId: string;
  const tokens = new Map<string, string>();
  const base = '/transfer-logistics';
  const itemPath = (id: string) => base + '/request-items/' + id;
  const shipPath = (id: string) => base + '/transfers/' + id;
  const driverPath = base + '/driver/shipments';
  const approvalPath = (id: string) => '/approvals/requests/' + id;
  const client = () => request(app.getHttpServer());
  const token = (role: string) => 'Bearer ' + tokens.get(role);
  const get = (path: string, role = 'admin') =>
    client().get(path).set('Authorization', token(role));
  const post = (path: string, body: object, role = 'admin') =>
    client().post(path).set('Authorization', token(role)).send(body);
  const act = (id: string, action: string, role?: string) =>
    post(shipPath(id) + '/actions', { action }, role);
  const receive = (
    id: string,
    usableQuantity: string,
    damagedQuantity = '0',
    requestKey = randomUUID(),
    role?: string,
  ) =>
    post(
      shipPath(id) + '/receipts',
      {
        requestKey,
        usableQuantity,
        damagedQuantity,
        notes: 'Counted at arrival',
      },
      role,
    );

  beforeAll(async () => {
    verifyInventoryTestUrl(process.env.DATABASE_URL);
    vi.stubEnv('TRANSFER_DEMO_ENABLED', 'true');
    vi.stubEnv('TRANSFER_OSRM_URL', '');
    app = (
      await Test.createTestingModule({ imports: [AppModule] }).compile()
    ).createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    db = app.get(PrismaService);
    const password = randomUUID();
    fixture = await createInventoryFixture(db, password);
    const roles = {
      admin: fixture.admin,
      reader: fixture.reader,
      driver: fixture.counter,
      approver: fixture.expiredReader,
    };
    for (const dedicated of [roles.driver, roles.approver]) {
      await db.rolePermission.deleteMany({
        where: { roleId: dedicated.role.id },
      });
      await db.roleAssignment.update({
        where: { id: dedicated.grant.id },
        data: { scopeType: 'COMPANY', siteId: null, expiresAt: null },
      });
    }
    const codes = new Map<string, string>();
    for (const [role, permissions] of Object.entries({
      admin: [
        'reservation.read',
        'reservation.create',
        'reservation.close',
        'stock_movement.create',
        'material_matching.read',
        'material_matching.run',
        'material_matching.confirm',
        'transfer.demo',
        'damage.read',
        'damage.report',
      ],
      reader: ['reservation.read', 'reservation.create'],
      driver: ['transfer.drive'],
      approver: [
        'approval.request.read',
        'approval.request.decide',
        'approval.transfer.approve',
      ],
    })) {
      for (const code of permissions) {
        const [resource, action] = code.split('.');
        const permission = await db.permission.upsert({
          where: { code },
          update: {},
          create: { code, resource, action },
        });
        codes.set(code, permission.id);
        await db.rolePermission.createMany({
          skipDuplicates: true,
          data: [
            {
              roleId: roles[role as keyof typeof roles].role.id,
              permissionId: permission.id,
            },
          ],
        });
      }
    }
    const foreignMember = await db.companyMember.create({
      data: {
        companyId: fixture.companyB.id,
        userId: fixture.reader.user.id,
        status: 'ACTIVE',
      },
    });
    const foreignDriver = await db.role.create({
      data: {
        companyId: fixture.companyB.id,
        name: 'Foreign driver',
        code: 'FOREIGN-DRIVER',
        rolePermissions: {
          create: { permissionId: codes.get('transfer.drive')! },
        },
      },
    });
    await db.roleAssignment.create({
      data: {
        companyMemberId: foreignMember.id,
        roleId: foreignDriver.id,
        scopeType: 'COMPANY',
        assignedById: fixture.admin.user.id,
        assignedAt: new Date(),
      },
    });
    for (const [role, { user }] of Object.entries(roles)) {
      const login = await client()
        .post('/auth/login')
        .send({ email: user.email, password })
        .expect(201);
      tokens.set(role, login.body.accessToken as string);
    }
    const workflow = await db.approvalWorkflow.create({
      data: {
        companyId: fixture.companyA.id,
        name: 'Transfer review',
        operationType: 'TRANSFER',
        isActive: true,
        approvalSteps: {
          create: {
            stepOrder: 1,
            name: 'Authorize dispatch',
            requiredPermissionId: codes.get('approval.transfer.approve')!,
          },
        },
      },
    });
    workflowId = workflow.id;
    const civic = await db.site.findFirstOrThrow({
      where: { projectId: fixture.civic.id },
      include: { inventoryLocations: true },
    });
    civicSite = civic.id;
    const material = await db.material.create({
      data: {
        code: 'SHIP-' + fixture.label,
        name: 'Waterproofing membrane',
        baseUnit: 'kg',
        categoryId: fixture.category.id,
      },
    });
    materialId = material.id;
    const batch = await db.materialBatch.create({
      data: {
        materialId,
        ownerCompanyId: fixture.companyA.id,
        batchCode: 'TRANSFER-DEMO',
      },
    });
    batchId = batch.id;
    const stock = await db.inventoryStock.create({
      data: {
        batchId,
        locationId: civic.inventoryLocations!.id,
        usableQuantity: '20',
      },
    });
    stockId = stock.id;
  }, 45_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    if (fixture) {
      const where = { companyId: fixture.companyA.id };
      await db.notification.deleteMany({ where });
      await db.damageReservationImpact.deleteMany({ where: { report: where } });
      await db.damageEvent.deleteMany({ where: { report: where } });
      await db.damageReport.deleteMany({ where });
      await db.webPushSubscription.deleteMany({
        where: {
          userId: { in: [fixture.counter.user.id, fixture.reader.user.id] },
        },
      });
      await db.transferReceipt.deleteMany({
        where: { logistics: { transfer: where } },
      });
      await db.transferLogisticsEvent.deleteMany({
        where: { logistics: { transfer: where } },
      });
      await db.transferLogistics.deleteMany({ where: { transfer: where } });
      await db.transferItem.deleteMany({ where: { transfer: where } });
      await db.transfer.deleteMany({ where });
      const approval = { workflow: where };
      await db.approvalDecision.deleteMany({
        where: { approvalRequest: approval },
      });
      await db.approvalStepInstance.deleteMany({
        where: { approvalRequest: approval },
      });
      await db.approvalRequest.deleteMany({ where: approval });
      await db.approvalStep.deleteMany({ where: { workflow: where } });
      await db.approvalWorkflow.deleteMany({ where });
      const matchWhere = { requestItem: { request: where } };
      await db.reservation.deleteMany({
        where: { matchConfirmation: { matchResult: matchWhere } },
      });
      await db.matchConfirmation.deleteMany({
        where: { matchResult: matchWhere },
      });
      await db.matchCandidate.deleteMany({
        where: { matchResult: matchWhere },
      });
      await db.matchResult.deleteMany({ where: matchWhere });
      await removeInventoryFixture(db, fixture);
    }
    await app?.close();
  }, 45_000);

  async function demand(amount: string, urgent = false) {
    const row = await db.materialRequest.create({
      data: {
        companyId: fixture.companyA.id,
        projectId: urgent ? fixture.civic.id : fixture.tower.id,
        siteId: urgent ? civicSite : fixture.towerSite.id,
        requestedById: fixture.admin.user.id,
        status: 'SUBMITTED',
        priority: urgent ? 'URGENT' : 'NORMAL',
        materialRequestItems: {
          create: { materialId, requestedQuantity: amount, unit: 'kg' },
        },
      },
      include: { materialRequestItems: true },
    });
    return row.materialRequestItems[0];
  }

  function hold(
    id: string,
    inventoryStockId: string,
    quantity: string,
    projectAllocationId?: string,
  ) {
    return db.reservation.create({
      data: {
        requestItemId: id,
        inventoryStockId,
        projectAllocationId,
        quantity,
        status: 'ACTIVE',
        reservedById: fixture.admin.user.id,
        reservedAt: new Date(),
      },
    });
  }
  async function approval(id: string) {
    const waiting = await act(id, 'READY').expect(201);
    expect(waiting.body.status).toBe('PENDING_APPROVAL');
    const approvalId = waiting.body.approval.id as string;
    const details = await get(approvalPath(approvalId), 'approver').expect(200);
    expect(details.body.operation.kind).toBe('TRANSFER');
    const stepId = details.body.stages[0].id as string;
    return { approvalId, stepId };
  }
  async function notices(role: string) {
    return (await get('/notifications', role).expect(200)).body;
  }

  it('exposes workspaces from verified grants and hides manager sections from the driver', async () => {
    await client().get('/auth/workspaces').expect(401);
    expect(
      (await get('/auth/workspaces', 'driver').expect(200)).body.workspaces,
    ).toEqual(['driver']);
    expect(
      (await get('/auth/workspaces', 'approver').expect(200)).body.workspaces,
    ).toEqual(['approvals']);
    const manager = (await get('/auth/workspaces', 'admin').expect(200)).body
      .workspaces;
    expect(manager).toEqual(
      expect.arrayContaining(['projects', 'inventory', 'transfer-logistics']),
    );
    expect(manager).not.toContain('driver');
    const mixed = (await get('/auth/workspaces', 'reader').expect(200)).body
      .workspaces;
    expect(mixed).toEqual(
      expect.arrayContaining(['driver', 'transfer-logistics']),
    );
  });

  it('enforces approval, assigned GPS, dispatch and receipt concurrency, and conserves usable, damaged and outstanding stock', async () => {
    await client().get(base).expect(401);
    const item = await demand('12.5');
    const match = await post(
      '/material-matching/request-items/' + item.id + '/run',
      {},
    ).expect(201);
    const confirmation = await post(
      '/material-matching/results/' + match.body.id + '/confirm',
      {},
    ).expect(201);
    const reservationId = confirmation.body.reservations[0].id as string;
    const workspace = await get(itemPath(item.id)).expect(200);
    expect(workspace.body).toMatchObject({
      recommendedSourceId: reservationId,
      reservedQuantity: '12.5',
    });
    expect(
      (await get(itemPath(item.id), 'reader').expect(200)).body.sources,
    ).toEqual([]);
    const create = (quantity: string, role?: string) =>
      post(itemPath(item.id) + '/transfers', { reservationId, quantity }, role);
    await create('-1').expect(400);
    await create('12.501').expect(409);
    await create('6.125', 'reader').expect(403);
    const race = await Promise.all([create('6.125'), create('6.125')]);
    expect(race.map((row) => row.status).sort((a, b) => a - b)).toEqual([
      201, 409,
    ]);
    const id = race.find((row) => row.status === 201)!.body.id as string;
    await client()
      .patch('/reservations/' + reservationId + '/close')
      .set('Authorization', token('admin'))
      .send({ status: 'RELEASED' })
      .expect(409);
    const { approvalId, stepId } = await approval(id);
    await act(id, 'DISPATCH').expect(409);
    await post(
      approvalPath(approvalId) + '/decisions',
      { decision: 'APPROVED', stepId },
      'reader',
    ).expect(404);
    const inbox = await get('/approvals/inbox', 'approver').expect(200);
    expect(inbox.body.items.map((row: { id: string }) => row.id)).toContain(
      approvalId,
    );
    const approvalNotice = (await notices('approver')).items.find(
      (row: { resourceId: string }) => row.resourceId === approvalId,
    );
    expect(approvalNotice).toMatchObject({
      eventType: 'TRANSFER_APPROVAL_REQUESTED',
      readAt: null,
    });
    expect((await notices('reader')).items).toHaveLength(0);
    await client()
      .patch('/notifications/' + approvalNotice.id + '/read')
      .set('Authorization', token('reader'))
      .expect(200);
    expect((await notices('approver')).unread).toBe(1);
    await client()
      .patch('/notifications/' + approvalNotice.id + '/read')
      .set('Authorization', token('approver'))
      .expect(200);
    expect((await notices('approver')).unread).toBe(0);
    await post(
      approvalPath(approvalId) + '/decisions',
      { decision: 'APPROVED', stepId },
      'approver',
    ).expect(201);
    expect(await db.stockMovement.count({ where: { referenceId: id } })).toBe(
      0,
    );
    await act(id, 'READY').expect(201);
    await post(shipPath(id) + '/driver', {
      driverId: fixture.reader.user.id,
    }).expect(403);
    await post(shipPath(id) + '/driver', {
      driverId: fixture.counter.user.id,
    }).expect(201);
    await post(shipPath(id) + '/driver', {
      driverId: fixture.counter.user.id,
    }).expect(201);
    expect(
      (await notices('driver')).items.filter(
        (row: { eventType: string }) => row.eventType === 'TRANSFER_READY',
      ),
    ).toHaveLength(1);
    expect((await get(driverPath, 'reader').expect(200)).body).toHaveLength(0);
    await get(shipPath(id), 'driver').expect(404);
    await get(driverPath + '/' + id, 'reader').expect(404);
    await post(driverPath + '/' + id + '/start', {}, 'reader').expect(404);
    await act(id, 'DISPATCH').expect(409);
    const starts = await Promise.all([
      post(driverPath + '/' + id + '/start', {}, 'driver'),
      post(driverPath + '/' + id + '/start', {}, 'driver'),
    ]);
    expect(starts.some((row) => row.status === 201)).toBe(true);
    await post(driverPath + '/' + id + '/start', {}, 'driver').expect(201);
    expect(
      (
        await db.inventoryStock.findUniqueOrThrow({ where: { id: stockId } })
      ).usableQuantity.toString(),
    ).toBe('13.875');
    expect(
      await db.stockMovement.count({
        where: { referenceId: id, destinationLocationId: null },
      }),
    ).toBe(1);
    expect(
      await db.inventoryStock.findUnique({
        where: { batchId_locationId: { batchId, locationId: fixture.east.id } },
      }),
    ).toBeNull();
    await db.transfer.update({
      where: { id },
      data: { dispatchedAt: new Date(Date.now() - 35_000) },
    });
    expect((await get(shipPath(id)).expect(200)).body.tracking.stale).toBe(
      true,
    );
    await post(shipPath(id) + '/driver', { driverId: null }).expect(409);
    await act(id, 'START_DEMO').expect(403);
    const positionPath = shipPath(id) + '/position';
    const fix = () => ({
      source: 'LIVE',
      latitude: 32.067,
      longitude: 34.771,
      accuracyMeters: 12,
      observedAt: new Date().toISOString(),
    });
    await post(positionPath, fix(), 'reader').expect(404);
    await post(
      positionPath,
      { ...fix(), accuracyMeters: 600 },
      'driver',
    ).expect(400);
    await post(
      positionPath,
      { ...fix(), observedAt: new Date(Date.now() - 60_000).toISOString() },
      'driver',
    ).expect(400);
    const routed = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        code: 'Ok',
        routes: [{ distance: 8400, duration: 625 }],
      }),
    );
    const previousRouter = process.env.TRANSFER_LIVE_OSRM_URL;
    process.env.TRANSFER_LIVE_OSRM_URL =
      'https://private-router.example.invalid';
    try {
      const offRoute = await post(
        positionPath,
        { ...fix(), latitude: 32.2 },
        'driver',
      ).expect(201);
      expect(offRoute.body.tracking.routeMatch).toBe('OFF_ROUTE');
      expect(offRoute.body.estimatedArrivalAt).toBeNull();
      expect(offRoute.body.plannedArrivalAt).toEqual(expect.any(String));
      expect(routed).not.toHaveBeenCalled();
      const detail = await get(shipPath(id)).expect(200);
      expect(detail.body).toMatchObject({
        status: 'IN_TRANSIT',
        remainingDistanceKm: 8.4,
        remainingSeconds: 625,
        estimateBasis: 'LIVE_ROAD',
        plannedArrivalAt: offRoute.body.plannedArrivalAt,
        route: offRoute.body.route,
      });
      expect(detail.body.estimatedArrivalAt).not.toBe(
        detail.body.plannedArrivalAt,
      );
      await get(driverPath + '/' + id, 'driver').expect(200);
      expect(routed).toHaveBeenCalledOnce();
      expect(
        await db.transferReceipt.count({ where: { transferId: id } }),
      ).toBe(0);
    } finally {
      routed.mockRestore();
      if (previousRouter === undefined)
        delete process.env.TRANSFER_LIVE_OSRM_URL;
      else process.env.TRANSFER_LIVE_OSRM_URL = previousRouter;
    }
    await db.transferLogisticsEvent.updateMany({
      where: { transferId: id, type: 'LIVE_LOCATION' },
      data: { occurredAt: new Date(Date.now() - 5000) },
    });
    const reading = fix();
    expect(
      (await post(positionPath, reading, 'driver').expect(201)).body.tracking
        .stale,
    ).toBe(false);
    await post(positionPath, reading, 'driver').expect(409);
    await db.transferLogisticsEvent.updateMany({
      where: { transferId: id, type: 'LIVE_LOCATION' },
      data: { occurredAt: new Date(Date.now() - 5000) },
    });
    const arrived = await post(positionPath, fix(), 'driver').expect(201);
    expect(arrived.body).toMatchObject({
      status: 'ARRIVED',
      arrivalSource: 'GPS',
      canTrack: false,
    });
    await post(positionPath, fix(), 'driver').expect(409);
    expect(
      (await notices('admin')).items.filter(
        (row: { eventType: string }) => row.eventType === 'TRANSFER_ARRIVED',
      ),
    ).toHaveLength(1);
    await receive(id, '2', '0', randomUUID(), 'driver').expect(404);
    await receive(id, '7').expect(409);
    const key = randomUUID();
    const receipts = await Promise.all([
      receive(id, '3', '1', key),
      receive(id, '3', '1', key),
    ]);
    expect(receipts.some((row) => row.status === 201)).toBe(true);
    expect((await receive(id, '3', '1', key).expect(201)).body).toMatchObject({
      status: 'PARTIALLY_RECEIVED',
      inTransitQuantity: '2.125',
      receivedQuantity: '3',
      receivedDamagedQuantity: '1',
    });
    await receive(id, '2.126').expect(409);
    await receive(id, '2.125').expect(201);
    const destination = await db.inventoryStock.findUniqueOrThrow({
      where: { batchId_locationId: { batchId, locationId: fixture.east.id } },
    });
    expect([
      destination.usableQuantity.toString(),
      destination.damagedQuantity.toString(),
    ]).toEqual(['5.125', '1']);
    expect(await db.transferReceipt.count({ where: { transferId: id } })).toBe(
      2,
    );
    const linked = await db.damageReport.findMany({
      where: { receipt: { transferId: id } },
    });
    expect(linked).toHaveLength(1);
    expect(linked[0]).toMatchObject({
      inventoryStockId: destination.id,
      sourceCondition: 'DAMAGED',
      reason: 'TRANSPORT_DAMAGE',
    });
    expect(linked[0].reportedQuantity.toString()).toBe('1');
    expect(linked[0].heldQuantity?.toString()).toBe('1');
    await post('/damage-waste/receipts/' + linked[0].receiptId + '/report', {})
      .expect(201)
      .expect((result) => {
        expect(result.body.id).toBe(linked[0].id);
      });
    expect(
      await db.transferLogisticsEvent.count({
        where: { transferId: id, type: 'GPS_ARRIVED' },
      }),
    ).toBe(1);
    const open = await db.reservation.findMany({
      where: {
        requestItemId: item.id,
        status: { in: ['ACTIVE', 'IN_TRANSIT', 'CONSUMED'] },
      },
    });
    expect(
      open
        .filter((row) => row.status === 'ACTIVE')
        .map((row) => row.quantity.toString()),
    ).toEqual(['6.375']);
    expect(open.some((row) => row.status === 'IN_TRANSIT')).toBe(false);
    expect(
      (
        await db.materialRequest.findUniqueOrThrow({
          where: { id: item.requestId },
        })
      ).status,
    ).toBe('PARTIALLY_FULFILLED');
  }, 45_000);

  it('rejects a cross-company reservation, protects urgent local demand and releases a rejected plan', async () => {
    const item = await demand('2');
    const urgent = await demand('100', true);
    const foreign = await hold(item.id, fixture.foreignStock.id, '2');
    const local = await hold(item.id, stockId, '2');
    const path = itemPath(item.id) + '/transfers';
    await post(path, { reservationId: foreign.id, quantity: '2' }).expect(403);
    await post(path, { reservationId: local.id, quantity: '2' }).expect(409);
    await db.materialRequest.update({
      where: { id: urgent.requestId },
      data: { status: 'CANCELLED' },
    });
    const shipment = await post(path, {
      reservationId: local.id,
      quantity: '2',
    }).expect(201);
    const id = shipment.body.id as string;
    const { approvalId, stepId } = await approval(id);
    await post(
      approvalPath(approvalId) + '/decisions',
      { decision: 'REJECTED', reason: 'Keep for local works', stepId },
      'approver',
    ).expect(201);
    await act(id, 'DISPATCH').expect(409);
    expect((await get(shipPath(id)).expect(200)).body.status).toBe('REJECTED');
    expect(
      (await db.reservation.findUniqueOrThrow({ where: { id: local.id } }))
        .status,
    ).toBe('ACTIVE');
    const cancelled = await post(path, {
      reservationId: local.id,
      quantity: '2',
    }).expect(201);
    const cancelledId = cancelled.body.id as string;
    const before = await db.inventoryStock.findUniqueOrThrow({
      where: { id: stockId },
    });
    expect((await act(cancelledId, 'CANCEL').expect(201)).body.status).toBe(
      'CANCELLED',
    );
    await act(cancelledId, 'DISPATCH').expect(409);
    expect(
      await db.stockMovement.count({ where: { referenceId: cancelledId } }),
    ).toBe(0);
    expect(
      (
        await db.inventoryStock.findUniqueOrThrow({ where: { id: stockId } })
      ).usableQuantity.equals(before.usableQuantity),
    ).toBe(true);
    expect(
      (await db.reservation.findUniqueOrThrow({ where: { id: local.id } }))
        .status,
    ).toBe('ACTIVE');
    expect(await db.stockMovement.count({ where: { referenceId: id } })).toBe(
      0,
    );
  }, 25_000);

  it('settles an allocated same-project demo on a simulated route without automatic receipt', async () => {
    await db.approvalWorkflow.update({
      where: { id: workflowId },
      data: { isActive: false },
    });
    const item = await demand('2.5');
    const batch = await db.materialBatch.create({
      data: {
        materialId,
        ownerCompanyId: fixture.companyA.id,
        batchCode: 'DEMO-ALLOCATED',
      },
    });
    const stock = await db.inventoryStock.create({
      data: {
        batchId: batch.id,
        locationId: fixture.projectWarehouse.id,
        usableQuantity: '10',
      },
    });
    const allocation = await db.projectAllocation.create({
      data: {
        inventoryStockId: stock.id,
        projectId: fixture.tower.id,
        quantity: '4.25',
      },
    });
    const reservation = await hold(item.id, stock.id, '2.5', allocation.id);
    const planned = await post(itemPath(item.id) + '/transfers', {
      reservationId: reservation.id,
      quantity: '2.5',
      demo: true,
    }).expect(201);
    const id = planned.body.id as string;
    await act(id, 'READY').expect(201);
    await act(id, 'DISPATCH').expect(201);
    expect(
      (
        await db.projectAllocation.findUniqueOrThrow({
          where: { id: allocation.id },
        })
      ).quantity.toString(),
    ).toBe('1.75');
    await act(id, 'START_DEMO').expect(201);
    await db.transferLogistics.update({
      where: { transferId: id },
      data: { demoStartedAt: new Date(Date.now() - 25_000) },
    });
    const simulation = await get(shipPath(id)).expect(200);
    expect(simulation.body.tracking).toMatchObject({
      mode: 'DEMO',
      progress: 1,
    });
    await act(id, 'DEMO_ARRIVE').expect(201);
    expect(await db.transferReceipt.count({ where: { transferId: id } })).toBe(
      0,
    );
    expect(
      (await notices('admin')).items.some(
        (row: { eventType: string }) =>
          row.eventType === 'TRANSFER_DEMO_ARRIVED',
      ),
    ).toBe(true);
    expect((await receive(id, '2.5').expect(201)).body.status).toBe(
      'COMPLETED',
    );
    expect(
      (
        await db.materialRequest.findUniqueOrThrow({
          where: { id: item.requestId },
        })
      ).status,
    ).toBe('FULFILLED');
  }, 25_000);

  it('authorizes Web Push ownership, protects the endpoint in storage and marks notifications as read', async () => {
    const vapid = generateVAPIDKeys();
    vi.stubEnv('WEB_PUSH_VAPID_SUBJECT', 'mailto:qa@example.invalid');
    vi.stubEnv('WEB_PUSH_VAPID_PUBLIC_KEY', vapid.publicKey);
    vi.stubEnv('WEB_PUSH_VAPID_PRIVATE_KEY', vapid.privateKey);
    const path = '/notifications/push/subscriptions';
    const sub = {
      endpoint:
        'https://fcm.googleapis.com/fcm/send/rebuild-isolated-test-' +
        randomUUID(),
      keys: {
        p256dh: vapid.publicKey,
        auth: Buffer.alloc(16).toString('base64url'),
      },
    };
    await client().post(path).send(sub).expect(401);
    await post(
      path,
      { ...sub, endpoint: 'https://fcm.googleapis.com.example.invalid/a' },
      'driver',
    ).expect(400);
    await post(path, sub, 'driver').expect(201);
    await post(path, sub, 'reader').expect(409);
    await client()
      .delete(path)
      .set('Authorization', token('reader'))
      .send({ endpoint: sub.endpoint })
      .expect(200);
    const stored = await db.webPushSubscription.findFirstOrThrow({
      where: { userId: fixture.counter.user.id },
    });
    expect(stored.encryptedSubscription).not.toContain(sub.endpoint);
    await client()
      .delete(path)
      .set('Authorization', token('driver'))
      .send({ endpoint: sub.endpoint })
      .expect(200);
    expect(
      await db.webPushSubscription.count({
        where: { userId: fixture.counter.user.id },
      }),
    ).toBe(0);
    await client()
      .patch('/notifications/read-all')
      .set('Authorization', token('driver'))
      .expect(200);
    expect((await notices('driver')).unread).toBe(0);
  });

  it('rejects a direct reservation when stored mandatory specifications conflict', async () => {
    const attribute = await db.attributeDefinition.create({
      data: {
        code: 'TRANSFER-QA-' + fixture.label,
        name: 'Thickness',
        dataType: 'NUMBER',
        unit: 'mm',
      },
    });
    try {
      await db.categoryAttribute.create({
        data: {
          categoryId: fixture.category.id,
          attributeId: attribute.id,
          isHardConstraint: true,
        },
      });
      await db.materialAttributeValue.create({
        data: { materialId, attributeId: attribute.id, value: 16 },
      });
      const item = await demand('1');
      await db.materialRequestItem.update({
        where: { id: item.id },
        data: {
          technicalRequirements: {
            version: 1,
            attributes: [
              {
                attributeId: attribute.id,
                operator: 'eq',
                value: 12,
                unit: 'mm',
              },
            ],
          },
        },
      });
      await post('/reservations', {
        requestItemId: item.id,
        inventoryStockId: stockId,
        quantity: '1',
      }).expect(400);
      expect(
        await db.reservation.count({ where: { requestItemId: item.id } }),
      ).toBe(0);
    } finally {
      await db.materialAttributeValue.deleteMany({
        where: { attributeId: attribute.id },
      });
      await db.categoryAttribute.deleteMany({
        where: { attributeId: attribute.id },
      });
      await db.attributeDefinition.delete({ where: { id: attribute.id } });
    }
  });

  it('blocks a prepared transfer whose reservation is reduced by damage', async () => {
    await db.approvalWorkflow.updateMany({
      where: { companyId: fixture.companyA.id, operationType: 'TRANSFER' },
      data: { isActive: true },
    });
    const item = await demand('80');
    const source = (
      await db.inventoryStock.findUniqueOrThrow({ where: { id: stockId } })
    ).locationId;
    const batch = await db.materialBatch.create({
      data: {
        materialId,
        ownerCompanyId: fixture.companyA.id,
        batchCode: 'TRANSFER-DAMAGE-HOLD',
      },
    });
    const stock = await db.inventoryStock.create({
      data: { batchId: batch.id, locationId: source, usableQuantity: '100' },
    });
    const reservation = await hold(item.id, stock.id, '80');
    const created = await post(itemPath(item.id) + '/transfers', {
      reservationId: reservation.id,
      quantity: '80',
    }).expect(201);
    const id = created.body.id as string;
    const { approvalId, stepId } = await approval(id);
    await post(
      approvalPath(approvalId) + '/decisions',
      { decision: 'APPROVED', stepId },
      'approver',
    ).expect(201);
    await act(id, 'READY').expect(201);
    await post('/damage-waste/reports', {
      stockId: stock.id,
      quantity: '30',
      source: 'USABLE',
      reason: 'ACCIDENT',
      description: 'QA damage to prepared shipment stock',
      requestKey: randomUUID(),
    }).expect(201);
    await act(id, 'DISPATCH').expect(409);
    expect(await db.stockMovement.count({ where: { referenceId: id } })).toBe(
      0,
    );
    expect(
      (
        await db.reservation.findUniqueOrThrow({
          where: { id: reservation.id },
        })
      ).quantity.toString(),
    ).toBe('70');
  });
});
