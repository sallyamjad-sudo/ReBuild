import { ProcurementService } from '../project-fulfillment/procurement.service.js';
import { ProjectWorkflowService } from '../project-fulfillment/project-workflow.service.js';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { expect, it } from 'vitest';
import { AuthorizationService } from '../auth/authorization.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SupplierIntelligenceService } from './supplier-intelligence.service.js';
import { FulfillmentConfigurationService } from '../transfer-purchase-optimization/fulfillment-configuration.service.js';
import { requireQaDatabaseUrl, verifyQaDatabaseIdentity } from '../../test/qa-database-safety.js';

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

function serviceClient(tx: Prisma.TransactionClient, failAuditAction?: string) {
  const callbackClient = failAuditAction
    ? new Proxy(tx, {
        get(target, property, receiver) {
          if (property === 'auditLog') {
            const audit = Reflect.get(target, property, receiver) as object;
            return new Proxy(audit, {
              get(delegate, method, delegateReceiver) {
                if (method !== 'create') return Reflect.get(delegate, method, delegateReceiver);
                const original = Reflect.get(delegate, method, delegateReceiver) as (args: { data: { action?: string } }) => Promise<unknown>;
                return (args: { data: { action?: string } }) => {
                  if (args.data.action === failAuditAction)
                    throw new Error(`Synthetic audit failure for ${failAuditAction}`);
                  return original(args);
                };
              },
            });
          }
          return Reflect.get(target, property, receiver);
        },
      })
    : tx;
  return new Proxy(tx as object, {
    get(target, property, receiver) {
      if (property === '$transaction') {
        return async (callback: (client: Prisma.TransactionClient) => Promise<unknown>) => {
          await tx.$executeRawUnsafe('SAVEPOINT rebuild_service_call');
          try {
            const result = await callback(callbackClient);
            await tx.$executeRawUnsafe('RELEASE SAVEPOINT rebuild_service_call');
            return result;
          } catch (error) {
            await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT rebuild_service_call');
            await tx.$executeRawUnsafe('RELEASE SAVEPOINT rebuild_service_call');
            throw error;
          }
        };
      }
      return Reflect.get(target, property, receiver);
    },
  }) as unknown as PrismaService;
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
    const url = requireQaDatabaseUrl();
    if (process.env.DATABASE_URL !== url)
      throw new Error('Supplier intelligence requires the explicit isolated QA URL');
    const db = new PrismaService(new ConfigService({ DATABASE_URL: url }));
    await verifyQaDatabaseIdentity(db);
    try {
      const [identity] = await db.$queryRaw<
        Array<{ database: string; role: string; cluster: string }>
      >`
      SELECT current_database() AS database, current_user AS role, current_setting('cluster_name') AS cluster
    `;
      expect(identity).toMatchObject({
        database: process.env.REBUILD_QA_DATABASE_NAME,
        role: process.env.REBUILD_QA_DATABASE_ROLE,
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

integration(
  'enforces quotation and fulfillment maker-checker scopes and rolls back audit failures',
  async () => {
    const url = requireQaDatabaseUrl();
    if (process.env.DATABASE_URL !== url)
      throw new Error('Configuration approval tests require the explicit isolated QA URL');
    const db = new PrismaService(new ConfigService({ DATABASE_URL: url }));
    await verifyQaDatabaseIdentity(db);
    try {
      const before = await snapshot(db);
      const rollback = new Error('Roll back synthetic configuration approval fixtures');
      let tag: string | undefined;
      try {
        await db.$transaction(async (tx) => {
          const f = await fixture(tx);
          tag = f.tag;
          const maker = await tx.user.create({ data: { email: `${f.tag.toLowerCase()}-maker@example.invalid`, passwordHash: 'synthetic-no-login', firstName: 'Synthetic', lastName: 'Maker', status: 'ACTIVE' } });
          const checker = await tx.user.create({ data: { email: `${f.tag.toLowerCase()}-checker@example.invalid`, passwordHash: 'synthetic-no-login', firstName: 'Synthetic', lastName: 'Checker', status: 'ACTIVE' } });
          async function assign(userId: string, codes: string[], scopeType: 'COMPANY' | 'PROJECT' | 'SITE', projectId: string | null, siteId: string | null) {
            const member = await tx.companyMember.create({ data: { companyId: f.owner.id, userId, status: 'ACTIVE' } });
            const role = await tx.role.create({ data: { companyId: f.owner.id, name: `${f.tag}-${userId}`, code: `${f.tag}-${userId}` } });
            for (const code of codes) {
              const permission = await tx.permission.upsert({ where: { code }, update: {}, create: { code, resource: code.split('.')[0]!, action: code.split('.')[1]! } });
              await tx.rolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
            }
            await tx.roleAssignment.create({ data: { companyMemberId: member.id, roleId: role.id, scopeType, projectId, siteId, assignedById: userId, assignedAt: new Date(), isActive: true } });
          }
          await assign(maker.id, ['supplier_quotation.create', 'supplier_quotation.approve', 'fulfillment.rate.create', 'fulfillment.rate.approve'], 'COMPANY', null, null);
          await assign(checker.id, ['supplier_quotation.approve', 'fulfillment.rate.approve'], 'COMPANY', null, null);

          const siteOne = await tx.site.create({ data: { projectId: f.visible.id, name: `${f.tag}-site-1`, address: 'Synthetic integration site', status: 'ACTIVE' } });
          const siteTwo = await tx.site.create({ data: { projectId: f.visible.id, name: `${f.tag}-site-2`, address: 'Synthetic integration site', status: 'ACTIVE' } });
          const hiddenSite = await tx.site.create({ data: { projectId: f.hidden.id, name: `${f.tag}-site-hidden`, address: 'Synthetic integration site', status: 'ACTIVE' } });
          const verifier = await tx.user.create({ data: { email: `${f.tag.toLowerCase()}-verifier@example.invalid`, passwordHash: 'synthetic-no-login', firstName: 'Synthetic', lastName: 'Verifier', status: 'ACTIVE' } });
          await assign(verifier.id, ['fulfillment.location.verify'], 'PROJECT', f.visible.id, null);
          const siteOperator = await tx.user.create({ data: { email: `${f.tag.toLowerCase()}-site-operator@example.invalid`, passwordHash: 'synthetic-no-login', firstName: 'Synthetic', lastName: 'SiteOperator', status: 'ACTIVE' } });
          await assign(siteOperator.id, ['fulfillment.location.verify'], 'SITE', null, siteOne.id);

          const client = serviceClient(tx);
          const auth = new AuthorizationService(client);
          const quotations = new SupplierIntelligenceService(client, auth);
          const config = new FulfillmentConfigurationService(client, auth);
          const firstLocation = await config.verifyLocation(verifier.id, f.owner.id, { siteId: siteOne.id, latitude: '24.700001', longitude: '46.600001' });
          const secondLocation = await config.verifyLocation(verifier.id, f.owner.id, { siteId: siteTwo.id, latitude: '24.700002', longitude: '46.600002' });
          await expect(config.verifyLocation(verifier.id, f.owner.id, { siteId: hiddenSite.id, latitude: '24.700003', longitude: '46.600003' })).rejects.toMatchObject({ status: 403 });
          await expect(config.verifyLocation(siteOperator.id, f.owner.id, { siteId: siteTwo.id, latitude: '24.700004', longitude: '46.600004' })).rejects.toMatchObject({ status: 403 });
          await expect(config.verifyLocation(verifier.id, f.foreign.id, { siteId: siteOne.id, latitude: '24.700005', longitude: '46.600005' })).rejects.toMatchObject({ status: 404 });

          const now = new Date();
          const future = new Date(now.getTime() + 86_400_000);
          const quoteInput = {
            offerId: f.empty.offer.id, dispatchLocationId: '',
            reference: `${f.tag}-quote-1`, currencyCode: 'USD', unit: 'kg',
            unitPrice: '1.25', minimumQuantity: '0', handlingFee: '0', deliveryFee: '0',
            deliveryIncludesTransport: true, validFrom: new Date(now.getTime() - 60_000).toISOString(), validUntil: future.toISOString(),
          };
          const supplierDispatch = await tx.fulfillmentLocation.create({ data: { companyId: f.owner.id, supplierId: f.empty.vendor.id, latitude: '24.700006', longitude: '46.600006', verifiedAt: now, verifiedById: maker.id } });
          quoteInput.dispatchLocationId = supplierDispatch.id;
          const quote = await quotations.createQuotation(maker.id, f.owner.id, quoteInput);
          await tx.supplierQuantityCommitment.create({ data: { quotationId: quote.id, reference: `${f.tag}-commit-1`, confirmedQuantity: '5.001', remainingQuantity: '5.001', confirmedAt: now, readyAt: now, expiresAt: future } });
          const compareInput = { materialId: f.material.id, requiredQuantity: '5.001', currencyCode: 'USD' };
          const beforeApproval = await quotations.compare(f.companyUser, f.owner.id, compareInput);
          expect(beforeApproval.candidates.flatMap((candidate) => candidate.quotations).map((candidate) => candidate.id)).not.toContain(quote.id);
          await expect(quotations.approveQuotation(maker.id, f.owner.id, quote.id, 'self approval')).rejects.toMatchObject({ status: 403 });
          await expect(quotations.approveQuotation(checker.id, f.foreign.id, quote.id, 'cross-company')).rejects.toMatchObject({ status: 403 });
          await expect(quotations.approveQuotation(checker.id, f.owner.id, quote.id, 'approved synthetic quotation')).resolves.toMatchObject({ approvedById: checker.id });
          await expect(quotations.approveQuotation(checker.id, f.owner.id, quote.id, 'repeated')).rejects.toMatchObject({ status: 409 });
          const afterApproval = await quotations.compare(f.companyUser, f.owner.id, compareInput);
          expect(afterApproval.candidates.flatMap((candidate) => candidate.quotations).map((candidate) => candidate.id)).toContain(quote.id);

          const approvalFailureQuote = await quotations.createQuotation(maker.id, f.owner.id, { ...quoteInput, reference: `${f.tag}-quote-approval-failure` });
          await tx.supplierQuantityCommitment.create({ data: { quotationId: approvalFailureQuote.id, reference: `${f.tag}-commit-approval-failure`, confirmedQuantity: '5.001', remainingQuantity: '5.001', confirmedAt: now, readyAt: now, expiresAt: future } });
          const failQuoteApprovalClient = serviceClient(tx, 'SUPPLIER_QUOTATION_APPROVED');
          const failQuoteApprovalService = new SupplierIntelligenceService(failQuoteApprovalClient, new AuthorizationService(failQuoteApprovalClient));
          await expect(failQuoteApprovalService.approveQuotation(checker.id, f.owner.id, approvalFailureQuote.id, 'audit rollback')).rejects.toThrow('Synthetic audit failure');
          expect(await tx.supplierQuotation.findUniqueOrThrow({ where: { id: approvalFailureQuote.id }, select: { approvedAt: true, approvedById: true } })).toEqual({ approvedAt: null, approvedById: null });

          const createFailureClient = serviceClient(tx, 'SUPPLIER_QUOTATION_CREATED');
          const createFailureService = new SupplierIntelligenceService(createFailureClient, new AuthorizationService(createFailureClient));
          await expect(createFailureService.createQuotation(maker.id, f.owner.id, { ...quoteInput, reference: `${f.tag}-quote-create-failure` })).rejects.toThrow('Synthetic audit failure');
          expect(await tx.supplierQuotation.count({ where: { reference: `${f.tag}-quote-create-failure` } })).toBe(0);

          const rateInput = {
            materialId: f.material.id, originId: firstLocation.id, destinationId: secondLocation.id,
            vehicleProfile: 'truck', currencyCode: 'USD', capacityQuantity: '10', fixedChargePerTrip: '20',
            handlingSeconds: 60, effectiveFrom: new Date(now.getTime() - 60_000).toISOString(), effectiveUntil: future.toISOString(),
          };
          await expect(config.createRate(maker.id, f.owner.id, { ...rateInput, capacityQuantity: '0' })).rejects.toMatchObject({ status: 400 });
          await expect(config.createRate(maker.id, f.owner.id, { ...rateInput, originId: randomUUID() })).rejects.toMatchObject({ status: 409 });
          const rate = await config.createRate(maker.id, f.owner.id, rateInput);
          await expect(config.approveRate(maker.id, f.owner.id, rate.id, 'self approval')).rejects.toMatchObject({ status: 403 });
          await expect(config.approveRate(checker.id, f.foreign.id, rate.id, 'cross-company')).rejects.toMatchObject({ status: 403 });
          await expect(config.approveRate(checker.id, f.owner.id, rate.id, 'approved synthetic transport rate')).resolves.toMatchObject({ approvedById: checker.id });
          await expect(config.createRate(maker.id, f.owner.id, rateInput)).rejects.toMatchObject({ status: 409 });
          await expect(config.approveRate(checker.id, f.owner.id, rate.id, 'repeated')).rejects.toMatchObject({ status: 409 });

          const failingRate = await config.createRate(maker.id, f.owner.id, { ...rateInput, vehicleProfile: 'van' });
          const failApprovalClient = serviceClient(tx, 'FULFILLMENT_RATE_APPROVED');
          const failApprovalService = new FulfillmentConfigurationService(failApprovalClient, new AuthorizationService(failApprovalClient));
          await expect(failApprovalService.approveRate(checker.id, f.owner.id, failingRate.id, 'audit rollback')).rejects.toThrow('Synthetic audit failure');
          expect((await tx.fulfillmentRate.findUniqueOrThrow({ where: { id: failingRate.id }, select: { approvedAt: true, approvedById: true } }))).toEqual({ approvedAt: null, approvedById: null });

          await expect(config.createRate(maker.id, f.owner.id, { ...rateInput, effectiveFrom: new Date(now.getTime() - 172_800_000).toISOString(), effectiveUntil: new Date(now.getTime() - 86_400_000).toISOString() })).rejects.toMatchObject({ status: 400 });
          await expect(quotations.compare(f.projectUser, f.owner.id, compareInput)).rejects.toMatchObject({ status: 403 });
          throw rollback;
        }, { timeout: 30_000 });
      } catch (error) {
        if (error !== rollback) throw error;
      } finally {
        expect(await snapshot(db)).toEqual(before);
        if (tag) expect(await db.company.count({ where: { name: { startsWith: tag } } })).toBe(0);
      }
    } finally {
      await db.$disconnect();
    }
  },
  45_000,
);
