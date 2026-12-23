import { NotificationsService } from '../notifications/notifications.service.js';
import { StockMovementsService } from '../stock-movements/stock-movements.service.js';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuthorizationService } from '../auth/authorization.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { BoqService } from './boq.service.js';
import { ProcurementService } from './procurement.service.js';
import { ProjectDocumentsService } from './project-documents.service.js';
import { ProjectWorkflowService } from './project-workflow.service.js';
import { requireQaDatabaseUrl, verifyQaDatabaseIdentity } from '../../test/qa-database-safety.js';

// Opt in only for the dedicated Feature 7 PostgreSQL instance. All rows are synthetic.
const integration =
  process.env.RUN_FEATURE7_DB_INTEGRATION === '1' ? describe : describe.skip;
const pdf = Buffer.from('%PDF-1.7\nSynthetic Feature 7 QA\n%%EOF\n');
const incoming = {
  originalname: 'synthetic-estimate.pdf',
  mimetype: 'application/pdf',
  buffer: pdf,
};
const futureDate = (days: number) => new Date(Date.now() + days * 86_400_000);
const dateString = (days: number) =>
  futureDate(days).toISOString().slice(0, 10);

integration('Feature 7 on isolated PostgreSQL', () => {
  let db: PrismaService;
  let workflow: ProjectWorkflowService;
  let boqs: BoqService;
  let procurement: ProcurementService;
  let documents: ProjectDocumentsService;
  let userId: string;
  let approverId: string;
  let companyId: string;
  let projectId: string;
  let otherProjectId: string;
  let otherCompanyProjectId: string;
  let materialId: string;
  let demandId: string;
  let approvedBoqId: string;
  const prefix = 'SYNTHETIC-F7-' + randomUUID().slice(0, 8);
  const line = () => ({
    itemCode: 'L01',
    description: 'Synthetic aggregate',
    materialId,
    unit: 'kg',
    quantity: '10.125',
    estimatedUnitCost: '2.50',
  });

  beforeAll(async () => {
    const raw = requireQaDatabaseUrl();
    if (process.env.DATABASE_URL !== raw)
      throw new Error('Feature 7 requires the explicit isolated QA URL');
    db = new PrismaService(new ConfigService({ DATABASE_URL: raw }));
    await verifyQaDatabaseIdentity(db);
    const [identity] = await db.$queryRaw<
      Array<{ db: string; actor: string; cluster: string }>
    >`
      SELECT current_database() AS db, current_user AS actor, current_setting('cluster_name') AS cluster
    `;
    expect(identity).toMatchObject({
      db: process.env.REBUILD_QA_DATABASE_NAME,
      actor: process.env.REBUILD_QA_DATABASE_ROLE,
    });
    const migrations = await db.$queryRaw<Array<{ migration_name: string }>>`
      SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
      ORDER BY migration_name
    `;
    expect(migrations.map((row) => row.migration_name)).toEqual([
      '20261125170750_init_rebuild_schema',
      '20261126094514_add_match_confirmation',
      '20261202191000_add_site_warehouse_coordinates',
      '20261203120000_fulfillment_optimization',
      '20261203120000_smart_inventory',
      '20261203121000_catalog_enum_options',
      '20261203122000_dynamic_approval_workflow',
      '20261204120000_boq_procurement_documents',
      '20261204193000_matching_execution_metadata',
      '20261205120000_reservation_transfer_logistics',
      '20261205150000_transfer_execution_and_notifications',
      '20261206100000_damage_waste_management',
      '20261206101000_damage_stock_holds',
      '20261206102000_damage_case_codes',
      '20261206110000_qr_barcode_traceability',
      '20261222160000_purchase_receipt_conditions',
    ]);
    const auth = new AuthorizationService(db);
    workflow = new ProjectWorkflowService(db, auth);
    boqs = new BoqService(db, workflow);
    procurement = new ProcurementService(db, workflow, auth, new NotificationsService(db, auth), new StockMovementsService(db, auth));
    documents = new ProjectDocumentsService(db, workflow, auth);

    await db.$transaction(async (tx) => {
      const company = await tx.company.create({
        data: { name: prefix, status: 'ACTIVE' },
      });
      companyId = company.id;
      const outsider = await tx.company.create({
        data: { name: prefix + '-outsider', status: 'ACTIVE' },
      });
      const user = await tx.user.create({
        data: {
          email: prefix.toLowerCase() + '@example.invalid',
          passwordHash: 'synthetic-no-login',
          firstName: 'Synthetic',
          lastName: 'Feature7',
          status: 'ACTIVE',
        },
      });
      userId = user.id;
      const member = await tx.companyMember.create({
        data: { companyId, userId, status: 'ACTIVE' },
      });
      const project = (company: string, code: string) =>
        tx.project.create({
          data: {
            companyId: company,
            name: prefix + code,
            code: prefix + code,
            status: 'ACTIVE',
          },
        });
      projectId = (await project(companyId, '-project')).id;
      otherProjectId = (await project(companyId, '-other-project')).id;
      otherCompanyProjectId = (await project(outsider.id, '-other-company')).id;
      const role = await tx.role.create({
        data: { companyId, name: prefix, code: prefix },
      });
      const reviewer = await tx.user.create({data:{
        email:prefix.toLowerCase()+'-review@example.invalid', passwordHash:'synthetic-no-login',
        firstName:'Synthetic',lastName:'Reviewer',status:'ACTIVE',
      }});
      approverId = reviewer.id;
      const reviewerMembership = await tx.companyMember.create({data:{companyId,userId:approverId,status:'ACTIVE'}});
      await tx.roleAssignment.create({data:{companyMemberId:reviewerMembership.id,roleId:role.id,
        scopeType:'COMPANY',assignedById:userId,assignedAt:new Date()}});
      const projectRole = await tx.role.create({
        data: {
          companyId,
          name: prefix + '-project',
          code: prefix + '-project',
        },
      });
      for (const [resource, actions, roleId] of [
        ['boq', ['read', 'write', 'approve'], projectRole.id],
        ['documents', ['read', 'write'], projectRole.id],
        [
          'procurement',
          ['read', 'write', 'approve', 'receive'],
          role.id,
        ],
        ['procurement', ['order', 'issue'], projectRole.id],
        ['inventory_stock', ['create'], projectRole.id],
        ['stock_movement', ['create'], projectRole.id],
      ] as const) {
        for (const action of actions) {
          const code = resource + '.' + action;
          const perm = await tx.permission.upsert({
            where: { code },
            update: {},
            create: { code, action, resource },
          });
          await tx.rolePermission.create({
            data: { roleId, permissionId: perm.id },
          });
        }
      }
      await tx.roleAssignment.createMany({
        data: [
          {
            companyMemberId: member.id,
            roleId: projectRole.id,
            scopeType: 'PROJECT',
            projectId,
            assignedById: userId,
            assignedAt: new Date(),
          },
          {
            companyMemberId: member.id,
            roleId: role.id,
            scopeType: 'COMPANY',
            assignedById: userId,
            assignedAt: new Date(),
          },
        ],
      });
      const category = await tx.materialCategory.create({
        data: { name: prefix, code: prefix },
      });
      materialId = (
        await tx.material.create({
          data: {
            name: prefix,
            code: prefix,
            categoryId: category.id,
            baseUnit: 'kg',
          },
        })
      ).id;
    });
  });

  afterAll(async () => {
    await db?.$disconnect();
  });

  it('creates, revises, and approves a BOQ while producing exactly one demand per line', async () => {
    const draft = await boqs.create(projectId, userId, {
      code: prefix,
      title: 'Synthetic initial',
      items: [line()],
    });
    expect(draft.status).toBe('DRAFT');
    expect(await db.materialDemand.count({ where: { projectId } })).toBe(0);
    await boqs.approve(projectId, draft.id, userId);
    const revision = await boqs.revise(projectId, draft.id, userId, {
      title: 'Synthetic revision',
      items: [line()],
    });
    expect(revision.version).toBe(2);
    const approved = await boqs.approve(projectId, revision.id, userId);
    approvedBoqId = approved.id;
    demandId = approved.bOQItems[0].demand!.id;
    expect(approved.bOQItems[0].demand?.requiredQuantity.toFixed(3)).toBe(
      '10.125',
    );
    expect(
      await db.materialDemand.count({ where: { projectId, status: 'OPEN' } }),
    ).toBe(1);
    expect(
      await db.bOQ.findUnique({
        where: { id: draft.id },
        select: { status: true },
      }),
    ).toEqual({ status: 'SUPERSEDED' });
    await expect(boqs.approve(projectId, revision.id, userId)).rejects.toThrow(
      'Only the latest',
    );
    expect(
      await db.materialDemand.count({
        where: { boqItemId: approved.bOQItems[0].id },
      }),
    ).toBe(1);
    await expect(
      boqs.read(otherProjectId, approved.id, userId),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      boqs.read(otherCompanyProjectId, approved.id, userId),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('enforces the partial approval index and foreign keys in PostgreSQL', async () => {
    await expect(
      db.bOQ.create({
        data: {
          projectId,
          code: prefix,
          title: 'Synthetic conflicting approval',
          version: 99,
          status: 'APPROVED',
          preparedById: userId,
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
    await expect(
      db.materialDemand.create({
        data: {
          projectId,
          companyId,
          materialId,
          boqItemId: randomUUID(),
          requiredQuantity: 1,
          source: 'BOQ',
          status: 'OPEN',
        },
      }),
    ).rejects.toMatchObject({ code: 'P2003' });
    expect(
      await db.bOQ.count({
        where: { projectId, code: prefix, status: 'APPROVED' },
      }),
    ).toBe(1);
  });

  it('controls procurement and issues an approved quantity against a real supplier commitment', async () => {
    const supplier = await db.supplier.create({
      data: { companyId, name: prefix, status: 'ACTIVE' },
    });
    const now = new Date();
    const location = await db.fulfillmentLocation.create({
      data: {
        companyId,
        supplierId: supplier.id,
        latitude: 24.7,
        longitude: 46.7,
      },
    });
    const offer = await db.supplierMaterialOffer.create({
      data: {
        supplierId: supplier.id,
        materialId,
        unitPrice: '2.50',
        currencyCode: 'SAR',
        minimumOrderQuantity: 1,
      },
    });
    const quote = await db.supplierQuotation.create({
      data: {
        offerId: offer.id,
        dispatchLocationId: location.id,
        reference: prefix,
        currencyCode: 'SAR',
        unit: 'kg',
        unitPrice: '2.50',
        minimumQuantity: 1,
        deliveryIncludesTransport: false,
        validFrom: futureDate(-1),
        validUntil: futureDate(10),
        approvedAt: now,
        approvedById: userId,
      },
    });
    const commitment = await db.supplierQuantityCommitment.create({
      data: {
        quotationId: quote.id,
        reference: prefix,
        confirmedQuantity: '7',
        remainingQuantity: '7',
        confirmedAt: now,
        readyAt: futureDate(2),
        expiresAt: futureDate(10),
      },
    });
    const request = await procurement.createRequest(projectId, userId, {
      demandId,
      clientReference: prefix,
      quantity: '7',
    });
    expect(request.status).toBe('DRAFT');
    await expect(
      procurement.createRequest(projectId, userId, {
        demandId,
        clientReference: prefix,
        quantity: '1',
      }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      procurement.createRequest(projectId, userId, {
        demandId,
        clientReference: prefix + '-over',
        quantity: '3.126',
      }),
    ).rejects.toMatchObject({ status: 409 });
    await procurement.transitionRequest(
      projectId,
      request.id,
      userId,
      'PENDING_APPROVAL',
    );
    await procurement.transitionRequest(
      projectId,
      request.id,
      approverId,
      'APPROVED',
    );
    const input = {
      purchaseRequestItemId: request.purchaseRequestItems[0].id,
      supplierCommitmentId: commitment.id,
      orderNumber: prefix,
      quantity: '7',
      expectedDeliveryDate: dateString(4),
    };
    await expect(
      procurement.createOrder(projectId, userId, {
        ...input,
        expectedDeliveryDate: dateString(0),
      }),
    ).rejects.toThrow('before supplier readiness');
    const racedOrders = await Promise.allSettled([
      procurement.createOrder(projectId, userId, {
        ...input,
        orderNumber: prefix + '-race-a',
        quantity: '4',
      }),
      procurement.createOrder(projectId, userId, {
        ...input,
        orderNumber: prefix + '-race-b',
        quantity: '4',
      }),
    ]);
    expect(racedOrders.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(racedOrders.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(racedOrders.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { status: 409 },
    });
    const order = racedOrders.find((result) => result.status === 'fulfilled')!;
    if (order.status !== 'fulfilled') throw new Error('Expected one concurrent purchase order');
    await expect(
      procurement.createOrder(otherProjectId, userId, {
        ...input,
        orderNumber: prefix + '-unauthorized-project',
      }),
    ).rejects.toMatchObject({ status: 403 });
    const racedTotal = await db.purchaseOrderItem.aggregate({
        where: { purchaseRequestItemId: input.purchaseRequestItemId },
        _sum: { orderedQuantity: true },
      });
    expect(racedTotal._sum.orderedQuantity?.toFixed(3)).toBe('4.000');
    const remainder = await procurement.createOrder(projectId, userId, {
      ...input,
      orderNumber: prefix + '-remainder',
      quantity: '3',
    });
    expect(remainder.purchaseOrderItems[0].orderedQuantity.toFixed(3)).toBe('3.000');
    const winnerOrder = order.value;
    expect(winnerOrder.purchaseOrderItems[0].unitPrice.toFixed(2)).toBe('2.50');
    expect(winnerOrder.purchaseOrderItems[0].supplierCommitmentId).toBe(
      commitment.id,
    );
    await expect(
      procurement.transitionOrder(otherProjectId, winnerOrder.id, userId, 'ISSUED'),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      procurement.createOrder(projectId, userId, {
        ...input,
        orderNumber: prefix + '-over',
        quantity: '1',
      }),
    ).rejects.toMatchObject({ status: 409 });
    const issued = await procurement.transitionOrder(
      projectId,
      winnerOrder.id,
      userId,
      'ISSUED',
    );
    expect(issued.status).toBe('ISSUED');
    await procurement.transitionOrder(projectId, remainder.id, userId, 'ISSUED');
    const site = await db.site.create({
      data: { projectId, name: prefix + '-receipt-site', status: 'ACTIVE' },
    });
    const receiptLocation = await db.inventoryLocation.create({
      data: { companyId, siteId: site.id, isActive: true },
    });
    const batch = await db.materialBatch.create({
      data: {
        ownerCompanyId: companyId,
        supplierId: supplier.id,
        materialId,
        batchCode: prefix + '-receipt-batch',
      },
    });
    const requestKey = randomUUID();
    const receiptInput = {
      requestKey,
      batchId: batch.id,
      locationId: receiptLocation.id,
      usable: '1',
      damaged: '1',
      quarantined: '1',
    };
    const firstReceipt = await procurement.receive(
      projectId,
      winnerOrder.id,
      userId,
      receiptInput,
    );
    expect(firstReceipt.receivedQuantity.toFixed(3)).toBe('3.000');
    expect(
      await db.purchaseOrder.findUnique({
        where: { id: winnerOrder.id },
        select: { status: true },
      }),
    ).toEqual({ status: 'PARTIALLY_RECEIVED' });
    expect(
      (await procurement.receive(projectId, winnerOrder.id, userId, receiptInput)).id,
    ).toBe(firstReceipt.id);
    await expect(
      procurement.receive(projectId, winnerOrder.id, userId, {
        ...receiptInput,
        requestKey: randomUUID(),
        usable: '2',
        damaged: '0',
        quarantined: '0',
      }),
    ).rejects.toMatchObject({ status: 409 });
    const secondReceipt = await procurement.receive(
      projectId,
      winnerOrder.id,
      userId,
      {
        ...receiptInput,
        requestKey: randomUUID(),
        usable: '1',
        damaged: '0',
        quarantined: '0',
      },
    );
    expect(secondReceipt.receivedQuantity.toFixed(3)).toBe('1.000');
    expect(
      await db.purchaseReceiptLine.count({ where: { purchaseOrderId: winnerOrder.id } }),
    ).toBe(2);
    expect(
      await db.stockMovement.count({
        where: {
          reason: 'Purchase receipt ' + firstReceipt.id,
          movementType: 'RECEIPT',
        },
      }),
    ).toBe(3);
    const receivedStock = await db.inventoryStock.findUnique({
      where: { batchId_locationId: { batchId: batch.id, locationId: receiptLocation.id } },
      select: { usableQuantity: true, damagedQuantity: true, quarantinedQuantity: true },
    });
    expect({
      usable: receivedStock?.usableQuantity.toFixed(3),
      damaged: receivedStock?.damagedQuantity.toFixed(3),
      quarantined: receivedStock?.quarantinedQuantity.toFixed(3),
    }).toEqual({ usable: '2.000', damaged: '1.000', quarantined: '1.000' });
    expect(
      await db.purchaseOrder.findUnique({
        where: { id: winnerOrder.id },
        select: { status: true },
      }),
    ).toEqual({ status: 'RECEIVED' });
    expect(
      await db.purchaseRequest.findUnique({
        where: { id: request.id },
        select: { status: true },
      }),
    ).toEqual({ status: 'ORDERED' });
    expect(
      (
        await db.supplierQuantityCommitment.findUniqueOrThrow({
          where: { id: commitment.id },
        })
      ).remainingQuantity.toFixed(3),
    ).toBe('7.000');
    const revision = await boqs.revise(projectId, approvedBoqId, userId, {
      title: 'Synthetic blocked revision',
      items: [line()],
    });
    await expect(boqs.approve(projectId, revision.id, userId)).rejects.toThrow(
      'active procurement',
    );
  });

  it('stores and reads private bytes, rejects invalid storage, and rolls back a failed revision', async () => {
    const stored = await documents.upload(
      projectId,
      userId,
      'boqs',
      approvedBoqId,
      {},
      incoming,
    );
    expect(stored).not.toHaveProperty('content');
    expect(stored).not.toHaveProperty('storageKey');
    const downloaded = await documents.download(
      projectId,
      userId,
      'boqs',
      approvedBoqId,
      stored.id,
    );
    const chunks = [];
    for await (const chunk of downloaded.getStream())
      chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks)).toEqual(pdf);
    await expect(
      documents.download(
        otherProjectId,
        userId,
        'boqs',
        approvedBoqId,
        stored.id,
      ),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      db.$executeRaw`UPDATE "DocumentRecord" SET "fileSizeBytes" = 999 WHERE "id" = ${stored.id}::uuid`,
    ).rejects.toThrow();
    expect(
      (await db.documentRecord.findUniqueOrThrow({ where: { id: stored.id } }))
        .fileSizeBytes,
    ).toBe(BigInt(pdf.length));
    const audit = vi
      .spyOn(workflow, 'audit')
      .mockRejectedValueOnce(new Error('Synthetic rollback probe'));
    try {
      await expect(
        documents.upload(
          projectId,
          userId,
          'boqs',
          approvedBoqId,
          { previousDocumentId: stored.id },
          incoming,
        ),
      ).rejects.toThrow('Synthetic rollback probe');
    } finally {
      audit.mockRestore();
    }
    expect(
      await db.documentRecord.count({
        where: { previousDocumentId: stored.id },
      }),
    ).toBe(0);
    const revised = await documents.upload(
      projectId,
      userId,
      'boqs',
      approvedBoqId,
      { previousDocumentId: stored.id },
      incoming,
    );
    expect(revised.previousDocumentId).toBe(stored.id);
    await expect(
      documents.upload(
        projectId,
        userId,
        'boqs',
        approvedBoqId,
        { previousDocumentId: stored.id },
        incoming,
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(
      await db.documentRecord.count({ where: { boqId: approvedBoqId } }),
    ).toBe(2);
  });

  it('rolls back approval and its demand when auditing fails', async () => {
    const draft = await boqs.create(projectId, userId, {
      code: prefix + '-rollback',
      title: 'Synthetic rollback',
      items: [line()],
    });
    const audit = vi
      .spyOn(workflow, 'audit')
      .mockRejectedValueOnce(new Error('Synthetic approval rollback'));
    try {
      await expect(boqs.approve(projectId, draft.id, userId)).rejects.toThrow(
        'Synthetic approval rollback',
      );
    } finally {
      audit.mockRestore();
    }
    expect(
      await db.bOQ.findUnique({
        where: { id: draft.id },
        select: { status: true },
      }),
    ).toEqual({ status: 'DRAFT' });
    expect(
      await db.materialDemand.count({
        where: { boqItemId: draft.bOQItems[0].id },
      }),
    ).toBe(0);
  });
});
