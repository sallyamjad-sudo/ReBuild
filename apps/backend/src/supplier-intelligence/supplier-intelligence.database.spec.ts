import { ProcurementService } from '../project-fulfillment/procurement.service.js';
import { ProjectWorkflowService } from '../project-fulfillment/project-workflow.service.js';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { expect, it } from 'vitest';
import { AuthorizationService } from '../auth/authorization.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SupplierIntelligenceService } from './supplier-intelligence.service.js';

const integration =
  process.env.RUN_FEATURE8_DB_INTEGRATION === '1' ? it : it.skip;
const tables = [
  'SupplierQuotation',
  'SupplierQuantityCommitment',
  'PurchaseOrder',
  'PurchaseOrderItem',
  'PurchaseReceiptLine',
  'InventoryStock',
  'MaterialBatch',
  'InventoryLocation',
  'StockMovement',
  'ProjectAllocation',
  'Reservation',
  'FulfillmentRate',
] as const;

async function snapshot(db: Prisma.TransactionClient) {
  return Promise.all(
    tables.map(async (table) => {
      const [row] = await db.$queryRaw<
        Array<{ rows: bigint; digest: string }>
      >(Prisma.sql`
      SELECT count(*) AS rows, md5(coalesce(string_agg(md5(to_jsonb(t)::text), '' ORDER BY t.id), '')) AS digest
      FROM ${Prisma.raw('"' + table + '"')} t
    `);
      return { table, ...row };
    }),
  );
}

async function fixture(tx: Prisma.TransactionClient) {
  const tag = 'SYNTHETIC-F8-' + randomUUID().slice(0, 8);
  const hour = 3_600_000;
  const now = Date.now();
  const date = (hours: number) => new Date(now + hours * hour);
  const company = (name: string) =>
    tx.company.create({ data: { name: tag + name, status: 'ACTIVE' } });
  const owner = await company('-owner');
  const foreign = await company('-foreign');
  const project = (companyId: string, code: string) =>
    tx.project.create({
      data: { companyId, code: tag + code, name: tag + code, status: 'ACTIVE' },
    });
  const visible = await project(owner.id, '-visible');
  const hidden = await project(owner.id, '-hidden');
  const foreignProject = await project(foreign.id, '-foreign-project');
  const permission = await tx.permission.upsert({
    where: { code: 'supplier-intelligence.read' },
    update: {},
    create: {
      code: 'supplier-intelligence.read',
      resource: 'supplier-intelligence',
      action: 'read',
    },
  });
  const role = await tx.role.create({
    data: { companyId: owner.id, name: tag, code: tag },
  });
  await tx.rolePermission.create({
    data: { roleId: role.id, permissionId: permission.id },
  });
  const procurementRead = await tx.permission.upsert({
    where: { code: 'procurement.read' },
    update: {},
    create: {
      code: 'procurement.read',
      resource: 'procurement',
      action: 'read',
    },
  });
  await tx.rolePermission.create({
    data: { roleId: role.id, permissionId: procurementRead.id },
  });
  async function actor(scopeType: 'COMPANY' | 'PROJECT') {
    const user = await tx.user.create({
      data: {
        email:
          tag.toLowerCase() +
          '-' +
          scopeType.toLowerCase() +
          '@example.invalid',
        passwordHash: 'synthetic-no-login',
        firstName: 'Synthetic',
        lastName: 'Feature8',
        status: 'ACTIVE',
      },
    });
    const member = await tx.companyMember.create({
      data: { companyId: owner.id, userId: user.id, status: 'ACTIVE' },
    });
    await tx.roleAssignment.create({
      data: {
        companyMemberId: member.id,
        roleId: role.id,
        scopeType,
        projectId: scopeType === 'PROJECT' ? visible.id : null,
        assignedById: user.id,
        assignedAt: date(0),
      },
    });
    return user.id;
  }
  const companyUser = await actor('COMPANY');
  const projectUser = await actor('PROJECT');
  const category = await tx.materialCategory.create({
    data: { code: tag, name: tag },
  });
  const material = await tx.material.create({
    data: { categoryId: category.id, code: tag, name: tag, baseUnit: 'kg' },
  });
  async function supplier(companyId: string, suffix: string) {
    const vendor = await tx.supplier.create({
      data: { companyId, name: tag + suffix, status: 'ACTIVE' },
    });
    const offer = await tx.supplierMaterialOffer.create({
      data: {
        supplierId: vendor.id,
        materialId: material.id,
        unitPrice: '1',
        currencyCode: 'USD',
      },
    });
    const dispatch = await tx.fulfillmentLocation.create({
      data: {
        companyId,
        supplierId: vendor.id,
        latitude: '24',
        longitude: '46',
      },
    });
    return { vendor, offer, dispatch };
  }
  const first = await supplier(owner.id, '-first');
  const second = await supplier(owner.id, '-second');
  const outsider = await supplier(foreign.id, '-outside');
  const empty = await supplier(owner.id, '-empty');
  async function quote(
    source: typeof first,
    reference: string,
    terms: {
      unit?: string;
      currencyCode?: string;
      unitPrice?: string;
      remaining?: string;
      approved?: boolean;
      expired?: boolean;
      expiredCommitment?: boolean;
      handlingFee?: string | null;
    } = {},
  ) {
    const quotation = await tx.supplierQuotation.create({
      data: {
        offerId: source.offer.id,
        dispatchLocationId: source.dispatch.id,
        reference,
        currencyCode: terms.currencyCode ?? 'USD',
        unit: terms.unit ?? 'kg',
        unitPrice: terms.unitPrice ?? '1.2345',
        minimumQuantity: '0',
        handlingFee: terms.handlingFee === undefined ? '0' : terms.handlingFee,
        deliveryFee: '0.75',
        deliveryIncludesTransport: true,
        validFrom: date(-48),
        validUntil: date(terms.expired ? -1 : 48),
        approvedAt: terms.approved === false ? null : date(-40),
        approvedById: terms.approved === false ? null : companyUser,
      },
    });
    await tx.supplierQuantityCommitment.create({
      data: {
        quotationId: quotation.id,
        reference,
        confirmedQuantity: '5.001',
        remainingQuantity: terms.remaining ?? '5.001',
        confirmedAt: date(-24),
        expiresAt: date(terms.expiredCommitment ? -1 : 24),
        readyAt: date(1),
      },
    });
    return quotation.id;
  }
  const tie = [
    await quote(first, 'eligible-1'),
    await quote(first, 'eligible-2'),
  ].sort();
  const runnerUp = await quote(second, 'eligible', { unitPrice: '1.25' });
  const expiredQuote = await quote(first, 'expired', {
    expired: true,
    unitPrice: '0.01',
  });
  const pendingQuote = await quote(first, 'pending', {
    approved: false,
    unitPrice: '0.01',
  });
  const expiredCommitment = await quote(first, 'expired-commitment', {
    expiredCommitment: true,
  });
  const short = await quote(first, 'short', { remaining: '5.000' });
  const wrongUnit = await quote(first, 'different-unit', { unit: 'box' });
  const wrongCurrency = await quote(first, 'different-currency', {
    currencyCode: 'ILS',
  });
  const unknownFee = await quote(first, 'unknown-fee', { handlingFee: null });
  await quote(outsider, 'foreign', { unitPrice: '0.01' });

  const order = (
    projectId: string,
    suffix: string,
    supplierId = first.vendor.id,
  ) =>
    tx.purchaseOrder.create({
      data: {
        companyId: owner.id,
        projectId,
        supplierId,
        orderNumber: tag + suffix,
        status: 'ISSUED',
        currencyCode: 'USD',
        issuedAt: date(-10),
      },
    });
  const visibleOrder = await order(visible.id, '-visible');
  const hiddenOrder = await order(hidden.id, '-hidden');
  const unreceivedOrder = await order(
    visible.id,
    '-unreceived',
    second.vendor.id,
  );
  const batch = await tx.materialBatch.create({
    data: {
      materialId: material.id,
      supplierId: first.vendor.id,
      batchCode: tag,
    },
  });
  const line = (purchaseOrderId: string, unit: string) =>
    tx.purchaseOrderItem.create({
      data: {
        purchaseOrderId,
        materialId: material.id,
        orderedQuantity: '5.001',
        unitPrice: '1.23',
        unit,
      },
    });
  const kg = await line(visibleOrder.id, 'kg');
  const boxes = await line(visibleOrder.id, 'box');
  const hiddenLine = await line(hiddenOrder.id, 'kg');
  await line(unreceivedOrder.id, 'kg');
  const receipt = (
    purchaseOrderItemId: string,
    purchaseOrderId: string | null,
    receivedQuantity: string,
    hours: number,
  ) =>
    tx.purchaseReceiptLine.create({
      data: {
        purchaseOrderItemId,
        purchaseOrderId,
        materialBatchId: batch.id,
        receivedQuantity,
        receivedAt: date(hours),
        receivedById: companyUser,
      },
    });
  const received = [
    (await receipt(kg.id, visibleOrder.id, '2.999', -3)).id,
    (await receipt(kg.id, null, '2.001', -2)).id,
  ];
  await receipt(kg.id, hiddenOrder.id, '5', -2);
  await receipt(kg.id, visibleOrder.id, '5', -11);
  await receipt(boxes.id, visibleOrder.id, '5', -2);
  await receipt(hiddenLine.id, hiddenOrder.id, '5', -2);
  return {
    tag,
    owner,
    foreign,
    visible,
    hidden,
    foreignProject,
    material,
    companyUser,
    projectUser,
    first,
    second,
    empty,
    outsider,
    tie,
    runnerUp,
    expiredQuote,
    pendingQuote,
    expiredCommitment,
    short,
    wrongUnit,
    wrongCurrency,
    unknownFee,
    visibleOrder,
    kg,
    boxes,
    received,
  };
}

integration(
  'ranks real quotations, scopes procurement receipt evidence and preserves QA records after rollback',
  async () => {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('An authorized local QA connection is required');
    const target = new URL(url);
    if (
      target.protocol !== 'postgresql:' ||
      target.hostname !== '127.0.0.1' ||
      target.port !== '15437' ||
      target.pathname !== '/rebuild_feature7_qa' ||
      target.username !== 'rebuild_feature7_qa' ||
      target.search ||
      target.hash
    ) {
      throw new Error('Unexpected QA connection target');
    }
    const db = new PrismaService(new ConfigService({ DATABASE_URL: url }));
    try {
      const [identity] = await db.$queryRaw<
        Array<{ database: string; role: string; cluster: string }>
      >`
      SELECT current_database() AS database, current_user AS role, current_setting('cluster_name') AS cluster
    `;
      expect(identity).toEqual({
        database: 'rebuild_feature7_qa',
        role: 'rebuild_feature7_qa',
        cluster: 'rebuild-feature7-local',
      });
      const before = await snapshot(db);
      const rollback = new Error('Roll back synthetic Feature 8 fixtures');
      let tag: string | undefined;
      try {
        await db.$transaction(
          async (tx) => {
            const f = await fixture(tx);
            tag = f.tag;
            const seeded = await snapshot(tx);
            const client = tx as unknown as PrismaService;
            const service = new SupplierIntelligenceService(
              client,
              new AuthorizationService(client),
            );
            const input = {
              materialId: f.material.id,
              requiredQuantity: '5.001',
              currencyCode: 'USD',
            };
            const compare = () =>
              service.compare(f.companyUser, f.owner.id, input);
            const result = await compare();
            expect(result.ranking).toEqual([
              {
                supplierId: f.first.vendor.id,
                quotationId: f.tie[0],
                total: '6.9237345',
              },
              {
                supplierId: f.second.vendor.id,
                quotationId: f.runnerUp,
                total: '7.00125',
              },
            ]);
            expect((await compare()).ranking).toEqual(result.ranking);
            const candidates = result.candidates.flatMap(
              (supplier) => supplier.quotations,
            );
            expect(candidates.map(({ id }) => id)).not.toContain(
              f.expiredQuote,
            );
            expect(candidates.map(({ id }) => id)).not.toContain(
              f.pendingQuote,
            );
            expect(result.candidates.map(({ id }) => id)).not.toContain(
              f.outsider.vendor.id,
            );
            expect(
              result.candidates.find(({ id }) => id === f.empty.vendor.id)
                ?.missing,
            ).toEqual(['NO_CURRENT_APPROVED_QUOTATION']);
            const reasons = (id: string) =>
              candidates.find((quote) => quote.id === id)?.reasons;
            expect(reasons(f.expiredCommitment)).toEqual([
              'INSUFFICIENT_SINGLE_COMMITMENT',
            ]);
            expect(reasons(f.short)).toEqual([
              'INSUFFICIENT_SINGLE_COMMITMENT',
            ]);
            expect(reasons(f.wrongCurrency)).toEqual(['CURRENCY_MISMATCH']);
            expect(reasons(f.wrongUnit)).toEqual(['UNIT_MISMATCH']);
            expect(reasons(f.unknownFee)).toEqual([
              'COMPLETE_DELIVERED_COST_UNVERIFIED',
            ]);
            expect(
              (
                await service.compare(f.companyUser, f.owner.id, {
                  ...input,
                  currencyCode: 'EUR',
                })
              ).ranking,
            ).toEqual([]);
            expect(
              (
                await service.compare(f.companyUser, f.owner.id, {
                  ...input,
                  deadline: new Date(Date.now() + 7_200_000).toISOString(),
                })
              ).ranking,
            ).toEqual([]);
            await expect(
              service.compare(f.companyUser, f.foreign.id, input),
            ).rejects.toMatchObject({ status: 403 });
            await expect(
              service.compare(f.projectUser, f.owner.id, input),
            ).rejects.toMatchObject({ status: 403 });

            const scorecard = await service.scorecard(
              f.projectUser,
              f.visible.id,
              f.first.vendor.id,
            );
            const authorization = new AuthorizationService(client);
            const procurement = new ProcurementService(
              client,
              new ProjectWorkflowService(client, authorization),
              authorization,
            );
            const visibleOrders = await procurement.listOrders(
              f.visible.id,
              f.projectUser,
            );
            expect(
              visibleOrders
                .filter(({ supplierId }) => supplierId === f.first.vendor.id)
                .map(({ id }) => id),
            ).toEqual(scorecard.orderHistory.orders.map(({ id }) => id));
            await expect(
              procurement.listOrders(f.hidden.id, f.projectUser),
            ).rejects.toMatchObject({ status: 403 });
            expect(scorecard.orderHistory.orders.map(({ id }) => id)).toEqual([
              f.visibleOrder.id,
            ]);
            expect(scorecard.fulfillment).toMatchObject({
              observedLines: 1,
              totalLines: 2,
            });
            const observed = scorecard.fulfillment.lines.find(
              ({ orderLineId }) => orderLineId === f.kg.id,
            );
            expect(observed).toMatchObject({
              receivedQuantity: '5',
              difference: '-0.001',
            });
            expect(observed?.receiptEvidence.map(({ id }) => id)).toEqual(
              f.received,
            );
            expect(
              scorecard.fulfillment.lines.find(
                ({ orderLineId }) => orderLineId === f.boxes.id,
              )?.receivedQuantity,
            ).toBeNull();
            expect(scorecard.onTimeDelivery.status).toBe('NOT_MEASURABLE');
            expect(scorecard.quality.status).toBe('NOT_MEASURABLE');
            const unreceived = await service.scorecard(
              f.projectUser,
              f.visible.id,
              f.second.vendor.id,
            );
            expect(unreceived.fulfillment).toMatchObject({
              status: 'INSUFFICIENT_DATA',
              totalLines: 1,
              observedLines: 0,
            });
            await expect(
              service.scorecard(f.projectUser, f.hidden.id, f.first.vendor.id),
            ).rejects.toMatchObject({ status: 403 });
            await expect(
              service.scorecard(
                f.projectUser,
                f.foreignProject.id,
                f.first.vendor.id,
              ),
            ).rejects.toMatchObject({ status: 403 });
            await expect(
              service.scorecard(f.projectUser, f.visible.id, f.empty.vendor.id),
            ).rejects.toMatchObject({ status: 404 });
            expect(await snapshot(tx)).toEqual(seeded);
            throw rollback;
          },
          { timeout: 30_000 },
        );
      } catch (error) {
        if (error !== rollback) throw error;
      } finally {
        expect(await snapshot(db)).toEqual(before);
        if (tag)
          expect(
            await db.company.count({ where: { name: { startsWith: tag } } }),
          ).toBe(0);
      }
    } finally {
      await db.$disconnect();
    }
  },
  45_000,
);
