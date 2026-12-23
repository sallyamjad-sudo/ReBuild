import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { expect, it } from 'vitest';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthorizationService } from '../auth/authorization.service.js';
import { MaterialRequestsService } from '../material-requests/material-requests.service.js';
import { MaterialMatchingService } from '../material-matching/material-matching.service.js';
import type { SemanticMatchingProvider } from '../material-matching/semantic-matching.provider.js';
import type { RoutingProvider } from '../transfer-purchase-optimization/routing.provider.js';
import { TransferPurchaseOptimizationService } from '../transfer-purchase-optimization/transfer-purchase-optimization.service.js';
import { ProjectWorkflowService } from '../project-fulfillment/project-workflow.service.js';
import { BoqService } from '../project-fulfillment/boq.service.js';
import { ProcurementService } from '../project-fulfillment/procurement.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { StockMovementsService } from '../stock-movements/stock-movements.service.js';
import { MatchConfirmationService } from '../material-matching/match-confirmation.service.js';
import { TransferLogisticsService } from '../transfer-logistics/transfer-logistics.service.js';
import { TransferRouteProvider, TransferSourcePlanner } from '../transfer-logistics/logistics-planner.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { InventoryControlService } from '../inventory/inventory-control.service.js';
import { TraceabilityCodesService } from '../traceability/traceability-codes.service.js';
import { TraceabilityScanService } from '../traceability/traceability-scan.service.js';
import { ProjectAnalyticsService } from '../project-analytics/project-analytics.service.js';
import { SurplusShortageService } from './surplus-shortage.service.js';
import { requireQaDatabaseUrl, verifyQaDatabaseIdentity } from '../../test/qa-database-safety.js';

const integration = process.env.RUN_FEATURE46_DB_INTEGRATION === '1' ? it : it.skip;

integration('calculates site demand and free stock from PostgreSQL without double counting', async () => {
  const raw = requireQaDatabaseUrl();
  const db = new PrismaService(new ConfigService({ DATABASE_URL: raw }));
  await verifyQaDatabaseIdentity(db);
  const name = `SYNTHETIC-F46-${randomUUID().slice(0, 8)}`;
  const rollback = new Error('Rollback synthetic Feature 4 fixtures');
  try {
    await expect(db.$transaction(async (tx) => {
      const company = await tx.company.create({ data: { name, status: 'ACTIVE' } });
      const project = await tx.project.create({ data: { companyId: company.id, code: name, name, status: 'ACTIVE' } });
      const site = await tx.site.create({ data: { projectId: project.id, name, status: 'ACTIVE' } });
      const warehouse = await tx.warehouse.create({ data: { name, companyId: company.id, projectId: project.id, warehouseType: 'PROJECT' } });
      const location = await tx.inventoryLocation.create({ data: { companyId: company.id, warehouseId: warehouse.id } });
      const category = await tx.materialCategory.create({ data: { name, code: name } });
      const material = await tx.material.create({ data: { categoryId: category.id, name, code: name, baseUnit: 'kg' } });
      const user = await tx.user.create({ data: { email: `${name.toLowerCase()}@example.invalid`, passwordHash: 'synthetic-no-login', firstName: 'Synthetic', lastName: 'Feature4', status: 'ACTIVE' } });
      const batch = await tx.materialBatch.create({ data: { materialId: material.id, batchCode: name } });
      const stock = await tx.inventoryStock.create({ data: { batchId: batch.id, locationId: location.id, usableQuantity: '30.125', damagedQuantity: '2.000', quarantinedQuantity: '3.000' } });
      const request = await tx.materialRequest.create({ data: { companyId: company.id, projectId: project.id, siteId: site.id, requestedById: user.id, status: 'SUBMITTED', priority: 'NORMAL' } });
      const item = await tx.materialRequestItem.create({ data: { requestId: request.id, materialId: material.id, requestedQuantity: '10.000', unit: 'kg' } });
      const allocation = await tx.projectAllocation.create({ data: { inventoryStockId: stock.id, projectId: project.id, quantity: '5.000' } });
      await tx.reservation.create({ data: { requestItemId: item.id, inventoryStockId: stock.id, projectAllocationId: allocation.id, quantity: '4.000', status: 'ACTIVE', reservedById: user.id, reservedAt: new Date('2026-12-01T00:00:00Z'), expiresAt: new Date('2026-12-02T00:00:00Z') } });
      const held = await tx.reservation.create({ data: { requestItemId: item.id, inventoryStockId: stock.id, quantity: '3.000', status: 'ACTIVE', reservedById: user.id, reservedAt: new Date('2026-12-01T00:00:00Z'), expiresAt: new Date('2026-12-02T00:00:00Z') } });
      await tx.materialDemand.create({ data: { companyId: company.id, projectId: project.id, siteId: site.id, materialId: material.id, requiredQuantity: '10.125', fulfilledQuantity: '2.025', requiredByDate: new Date('2026-12-27T00:00:00Z'), source: 'MANUAL', status: 'PARTIALLY_FULFILLED' } });
      await tx.materialDemand.create({ data: { companyId: company.id, projectId: project.id, siteId: site.id, materialId: material.id, requiredQuantity: '5.000', fulfilledQuantity: '5.000', requiredByDate: new Date('2026-12-25T00:00:00Z'), source: 'MANUAL', status: 'FULFILLED' } });
      await tx.materialDemand.create({ data: { companyId: company.id, projectId: project.id, siteId: site.id, materialId: material.id, requiredQuantity: '9.000', fulfilledQuantity: '0', requiredByDate: new Date('2027-02-01T00:00:00Z'), source: 'MANUAL', status: 'OPEN' } });
      const transactionalClient = new Proxy(tx, {
        get(target, property) {
          if (property === '$transaction')
            return (fn: (connection: Prisma.TransactionClient) => unknown) => fn(tx);
          return Reflect.get(target, property, target) as unknown;
        },
      }) as unknown as PrismaService;
      const service = new SurplusShortageService(transactionalClient);
      const asOf = new Date('2026-12-22T00:00:00Z');
      expect((await service.getProjectedDemand(company.id, material.id, project.id, 10, asOf, site.id, tx)).toFixed()).toBe('8.1');
      expect((await service.getProjectedDemand(company.id, material.id, project.id, 0, asOf, site.id, tx)).toFixed()).toBe('0');
      expect((await service.getAvailableQuantity(company.id, material.id, location.id, tx)).toFixed()).toBe('22.125');
      const assessment = await service.createAssessment({ companyId: company.id, materialId: material.id, locationId: location.id, safetyStock: new Prisma.Decimal('1.000'), assessmentDate: asOf, planningHorizonDays: 10 });
      expect(assessment.availableQuantity.toFixed()).toBe('22.125');
      expect(assessment.projectedDemand.toFixed()).toBe('8.1');
      await tx.reservation.update({ where: { id: held.id }, data: { status: 'RELEASED', releasedAt: asOf } });
      expect((await service.getAvailableQuantity(company.id, material.id, location.id, tx)).toFixed()).toBe('25.125');
      await tx.materialDemand.updateMany({ where: { companyId: company.id, projectId: project.id, siteId: site.id, status: 'PARTIALLY_FULFILLED' }, data: { fulfilledQuantity: '10.125', status: 'FULFILLED' } });
      expect((await service.getProjectedDemand(company.id, material.id, project.id, 10, asOf, site.id, tx)).toFixed()).toBe('0');
      throw rollback;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead })).rejects.toBe(rollback);
    expect(await db.company.count({ where: { name } })).toBe(0);
  } finally {
    await db.$disconnect();
  }
}, 35_000);

integration('runs persisted optimization and what-if scenarios without operational side effects', async () => {
  const raw = requireQaDatabaseUrl();
  const db = new PrismaService(new ConfigService({ DATABASE_URL: raw }));
  await verifyQaDatabaseIdentity(db);
  const name = `SYNTHETIC-F56-${randomUUID().slice(0, 8)}`;
  const rollback = new Error('Rollback synthetic Features 5 and 6 fixtures');
  const route = {
    distanceMeters: 1250,
    durationSeconds: 240,
    geometry: { type: 'LineString' as const, coordinates: [[46.7, 24.7], [46.71, 24.71]] },
  };
  try {
    await expect(db.$transaction(async (tx) => {
      const transactionalClient = new Proxy(tx, {
        get(target, property) {
          if (property === '$transaction')
            return (fn: (connection: Prisma.TransactionClient) => unknown) => fn(tx);
          return Reflect.get(target, property, target) as unknown;
        },
      }) as unknown as PrismaService;
      const company = await tx.company.create({ data: { name, status: 'ACTIVE' } });
      const foreignCompany = await tx.company.create({ data: { name: `${name} foreign`, status: 'ACTIVE' } });
      const user = await tx.user.create({ data: { email: `${name.toLowerCase()}@example.invalid`, passwordHash: 'synthetic-no-login', firstName: 'Synthetic', lastName: 'Optimization', status: 'ACTIVE' } });
      const approver = await tx.user.create({ data: { email: `${name.toLowerCase()}-approver@example.invalid`, passwordHash: 'synthetic-no-login', firstName: 'Synthetic', lastName: 'Approver', status: 'ACTIVE' } });
      const member = await tx.companyMember.create({ data: { companyId: company.id, userId: user.id, status: 'ACTIVE' } });
      const role = await tx.role.create({ data: { companyId: company.id, name, code: name } });
      const approverMember = await tx.companyMember.create({ data: { companyId: company.id, userId: approver.id, status: 'ACTIVE' } });
      const approverRole = await tx.role.create({ data: { companyId: company.id, name: `${name} approver`, code: `${name}-approver` } });
      const requesterCodes = ['optimization.run', 'optimization.read', 'procurement.write', 'procurement.read', 'procurement.order', 'procurement.issue', 'procurement.receive', 'inventory_stock.create', 'inventory_stock.read', 'reservation.read', 'reservation.create', 'stock_movement.create', 'transfer.receive', 'transfer.drive', 'traceability.read', 'traceability.generate', 'traceability.scan', 'traceability.passport', 'analytics.read', 'boq.write', 'boq.approve', 'boq.read', 'material_requests.create', 'material_requests.submit', 'material_requests.read', 'material_matching.run', 'material_matching.confirm'];
      for (const code of requesterCodes) {
        const [resource, action] = code.split('.');
        const permission = await tx.permission.upsert({ where: { code }, update: {}, create: { code, action: action ?? 'read', resource } });
        await tx.rolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
      }
      const approvalPermission = await tx.permission.upsert({ where: { code: 'procurement.approve' }, update: {}, create: { code: 'procurement.approve', action: 'approve', resource: 'procurement' } });
      await tx.rolePermission.create({ data: { roleId: approverRole.id, permissionId: approvalPermission.id } });
      for (const code of ['approval.request.read', 'approval.request.decide', 'approval.transfer.approve']) {
        const permission = await tx.permission.upsert({ where: { code }, update: {}, create: { code, action: code.endsWith('.decide') ? 'decide' : 'approve', resource: 'approval' } });
        await tx.rolePermission.create({ data: { roleId: approverRole.id, permissionId: permission.id } });
      }
      await tx.roleAssignment.create({ data: { companyMemberId: member.id, roleId: role.id, scopeType: 'COMPANY', assignedAt: new Date(), assignedById: user.id } });
      await tx.roleAssignment.create({ data: { companyMemberId: approverMember.id, roleId: approverRole.id, scopeType: 'COMPANY', assignedAt: new Date(), assignedById: user.id } });
      const project = await tx.project.create({ data: { companyId: company.id, code: name, name, status: 'ACTIVE' } });
      const otherProject = await tx.project.create({ data: { companyId: company.id, code: `${name}-OTHER`, name: `${name} other`, status: 'ACTIVE' } });
      const destinationSite = await tx.site.create({ data: { projectId: project.id, name: `${name} destination`, status: 'ACTIVE' } });
      const destinationInventory = await tx.inventoryLocation.create({ data: { companyId: company.id, siteId: destinationSite.id } });
      const otherSite = await tx.site.create({ data: { projectId: otherProject.id, name: `${name} other site`, status: 'ACTIVE' } });
      const category = await tx.materialCategory.create({ data: { name, code: name } });
      const material = await tx.material.create({ data: { categoryId: category.id, name, code: name, baseUnit: 'kg' } });
      const authorization = new AuthorizationService(transactionalClient);
      const workflow = new ProjectWorkflowService(transactionalClient, authorization);
      const requests = new MaterialRequestsService(transactionalClient, authorization);
      const matching = new MaterialMatchingService(transactionalClient, authorization, {} as SemanticMatchingProvider);
      const boqs = new BoqService(transactionalClient, workflow);
      const notifications = new NotificationsService(transactionalClient, authorization);
      const movements = new StockMovementsService(transactionalClient, authorization);
      const procurement = new ProcurementService(transactionalClient, workflow, authorization, notifications, movements);
      const now = new Date();
      const at = (hours: number) => new Date(+now + hours * 3_600_000);
      const destination = await tx.fulfillmentLocation.create({ data: { companyId: company.id, siteId: destinationSite.id, longitude: '46.700000', latitude: '24.700000', verifiedAt: now, verifiedById: user.id, timeZone: 'Asia/Riyadh' } });
      const sourceWarehouse = await tx.warehouse.create({ data: { companyId: company.id, projectId: project.id, name: `${name} source`, warehouseType: 'PROJECT' } });
      const sourceLocation = await tx.inventoryLocation.create({ data: { companyId: company.id, warehouseId: sourceWarehouse.id } });
      const sourcePoint = await tx.fulfillmentLocation.create({ data: { companyId: company.id, warehouseId: sourceWarehouse.id, inventoryLocationId: sourceLocation.id, longitude: '46.710000', latitude: '24.710000', verifiedAt: now, verifiedById: user.id, timeZone: 'Asia/Riyadh' } });
      const batch = await tx.materialBatch.create({ data: { materialId: material.id, batchCode: name } });
      const stock = await tx.inventoryStock.create({ data: { batchId: batch.id, locationId: sourceLocation.id, usableQuantity: '6.000', damagedQuantity: '2.000', quarantinedQuantity: '1.000' } });
      const supplier = await tx.supplier.create({ data: { companyId: company.id, name, status: 'ACTIVE' } });
      const supplierPoint = await tx.fulfillmentLocation.create({ data: { companyId: company.id, supplierId: supplier.id, longitude: '46.720000', latitude: '24.720000', verifiedAt: now, verifiedById: user.id, timeZone: 'Asia/Riyadh' } });
      const offer = await tx.supplierMaterialOffer.create({ data: { supplierId: supplier.id, materialId: material.id, unitPrice: '1.25', currencyCode: 'SAR', minimumOrderQuantity: '1.000' } });
      const quote = await tx.supplierQuotation.create({ data: { offerId: offer.id, dispatchLocationId: supplierPoint.id, reference: name, currencyCode: 'SAR', unit: 'kg', unitPrice: '1.2500', minimumQuantity: '1.000', handlingFee: '0.00', deliveryFee: '0.00', deliveryIncludesTransport: false, validFrom: now, validUntil: at(24), approvedAt: now, approvedById: user.id } });
      const commitment = await tx.supplierQuantityCommitment.create({ data: { quotationId: quote.id, reference: name, confirmedQuantity: '4.250', remainingQuantity: '4.250', confirmedAt: now, readyAt: now, expiresAt: at(24) } });
      for (const origin of [sourcePoint, supplierPoint]) {
        await tx.fulfillmentRate.create({ data: { companyId: company.id, materialId: material.id, originId: origin.id, destinationId: destination.id, vehicleProfile: 'synthetic-truck', currencyCode: 'SAR', capacityQuantity: '10.000', fixedChargePerTrip: '0.50', chargePerKilometer: '0.1000', handlingPerUnit: '0.0000', deliveryChargePerTrip: '0.00', handlingSeconds: 30, effectiveFrom: now, effectiveUntil: at(24), approvedAt: now, approvedById: user.id } });
      }
      const allocation = await tx.projectAllocation.create({ data: { inventoryStockId: stock.id, projectId: project.id, quantity: '1.000' } });
      const newRequestItem = async (suffix: string, quantity: string, matchStock: boolean) => {
        const request = await requests.create({ companyId: company.id, projectId: project.id, siteId: destinationSite.id, priority: 'NORMAL', requiredByDate: at(10).toISOString().slice(0, 10), notes: suffix, items: [{ materialId: material.id, requestedQuantity: quantity, unit: 'kg' }] }, user.id);
        const submitted = await requests.submit(request.id, user.id);
        const item = submitted.materialRequestItems[0]!;
        if (matchStock) await matching.runMatching(item.id, user.id, 'STANDARD');
        return item;
      };
      // An expired timestamp alone does not release an ACTIVE hold. The linked hold is accounted for by its allocation.
      const sourceHoldItem = await newRequestItem('hold', '1.000', false);
      await tx.reservation.create({ data: { requestItemId: sourceHoldItem.id, inventoryStockId: stock.id, projectAllocationId: allocation.id, quantity: '0.750', status: 'ACTIVE', reservedById: user.id, reservedAt: at(-48), expiresAt: at(-24) } });
      await tx.reservation.create({ data: { requestItemId: sourceHoldItem.id, inventoryStockId: stock.id, quantity: '1.250', status: 'ACTIVE', reservedById: user.id, reservedAt: at(-48), expiresAt: at(-24) } });
      const mixedBoq = await boqs.create(project.id, user.id, { code: name, title: `${name} synthetic BOQ`, items: [{ itemCode: 'SYNTHETIC-MATERIAL', materialId: material.id, description: 'Synthetic material required by the lifecycle test', unit: 'kg', quantity: '7.000' }] });
      const approvedBoq = await boqs.approve(project.id, mixedBoq.id, user.id);
      const mixedItem = await newRequestItem('mixed', '7.000', true);
      const mixedDemand = approvedBoq.bOQItems[0]!.demand!;
      await procurement.linkRequestItem(project.id, user.id, mixedDemand.id, mixedItem.id);
      const transferBoq = await boqs.create(project.id, user.id, { code: `${name}-TRANSFER`, title: `${name} synthetic transfer BOQ`, items: [{ itemCode: 'SYNTHETIC-TRANSFER', materialId: material.id, description: 'Synthetic transfer demand from approved BOQ', unit: 'kg', quantity: '3.500' }] });
      const approvedTransferBoq = await boqs.approve(project.id, transferBoq.id, user.id);
      const transferDemand = approvedTransferBoq.bOQItems[0]!.demand!;
      const transferItem = await newRequestItem('transfer', '3.500', true);
      await procurement.linkRequestItem(project.id, user.id, transferDemand.id, transferItem.id);
      const purchaseItem = await newRequestItem('purchase', '2.000', false);
      const limitedItem = await newRequestItem('limited', '12.000', true);

      const optimizer = new TransferPurchaseOptimizationService(transactionalClient, authorization, { getRoute: async () => route } as RoutingProvider);
      const scope = { companyId: company.id, projectId: project.id, siteId: destinationSite.id };
      const run = (itemId: string) => optimizer.run(itemId, user.id, scope, { currencyCode: 'SAR', deadline: at(8).toISOString() });
      const mixed = await run(mixedItem.id);
      expect(mixed.recommendedCategory).toBe('MIXED');
      const mixedPlan = mixed.plans.find((plan) => plan.category === 'MIXED');
      expect(mixedPlan).toMatchObject({ transferQuantity: '3.75', purchaseQuantity: '3.25', remaining: '0', totalCost: '5.3125' });
      expect(mixedPlan?.shipments.reduce((sum, shipment) => sum.plus(shipment.quantity), new Prisma.Decimal(0)).toFixed(3)).toBe('7.000');
      const transfer = await run(transferItem.id);
      expect(transfer.recommendedCategory).toBe('TRANSFER');
      expect(transfer.runId).toBeDefined();
      await expect(optimizer.transferProposal(transferItem.id, transfer.runId!, user.id, scope)).resolves.toMatchObject({ lines: [{ stockId: stock.id, quantity: new Prisma.Decimal('3.5') }] });
      await tx.inventoryStock.update({ where: { id: stock.id }, data: { usableQuantity: '5.000' } });
      await expect(optimizer.transferProposal(transferItem.id, transfer.runId!, user.id, scope)).rejects.toMatchObject({ status: 409 });
      await tx.inventoryStock.update({ where: { id: stock.id }, data: { usableQuantity: '6.000' } });
      const purchase = await run(purchaseItem.id);
      expect(purchase.recommendedCategory).toBe('PURCHASE');
      const limited = await run(limitedItem.id);
      expect(limited.outcome).toBe('PARTIAL');
      expect(limited.plans.find((plan) => plan.category === 'PARTIAL')?.remaining).toBe('4');

      const before = {
        stock: await tx.inventoryStock.findUniqueOrThrow({ where: { id: stock.id } }),
        allocations: await tx.projectAllocation.findMany({ where: { inventoryStockId: stock.id }, orderBy: { id: 'asc' } }),
        reservations: await tx.reservation.findMany({ where: { inventoryStockId: stock.id }, orderBy: { id: 'asc' } }),
        commitment: await tx.supplierQuantityCommitment.findUniqueOrThrow({ where: { id: commitment.id } }),
        orders: await tx.purchaseOrder.count({ where: { companyId: company.id } }),
        transfers: await tx.transfer.count({ where: { companyId: company.id } }),
        movements: await tx.stockMovement.count({ where: { batchId: batch.id } }),
        demand: await tx.materialDemand.findUniqueOrThrow({ where: { id: mixedDemand.id } }),
        runs: await tx.optimizationRun.count({ where: { companyId: company.id } }),
        simulations: await tx.simulationScenario.count({ where: { companyId: company.id } }),
      };
      const simulated = await optimizer.simulate(mixedItem.id, user.id, scope, { currencyCode: 'SAR', deadline: at(8).toISOString(), scenarios: [
        { name: 'higher-demand', overrides: { requiredQuantity: '9.000' } },
        { name: 'lower-transfer-stock-and-higher-price', overrides: { sources: [{ sourceId: stock.id, maxQuantity: '1.000' }, { sourceId: commitment.id, unitPrice: '2.5000' }] } },
        { name: 'exclude-transfer', overrides: { sources: [{ sourceId: stock.id, exclude: true }] } },
      ] });
      expect(simulated.baseline.requiredQuantity).toBe('7');
      expect(simulated.baseline.plans.map((plan) => [plan.category, plan.quantity, plan.totalCost])).toEqual(mixed.plans.map((plan) => [plan.category, plan.quantity, plan.totalCost]));
      expect(simulated.scenarios[0]?.result.requiredQuantity).toBe('9');
      expect(simulated.scenarios[1]?.result.plans.some((plan) => plan.transferQuantity === '1')).toBe(true);
      expect(simulated.scenarios[2]?.result.plans.every((plan) => plan.transferQuantity === '0')).toBe(true);
      await expect(optimizer.simulate(mixedItem.id, user.id, scope, { currencyCode: 'SAR', deadline: at(8).toISOString(), scenarios: [{ name: 'over-capacity', overrides: { sources: [{ sourceId: stock.id, maxQuantity: '6.000' }] } }] })).rejects.toMatchObject({ status: 400 });
      await expect(optimizer.run(mixedItem.id, user.id, { companyId: company.id, projectId: otherProject.id, siteId: otherSite.id }, { currencyCode: 'SAR', deadline: at(8).toISOString() })).rejects.toMatchObject({ status: 404 });
      await expect(optimizer.run(mixedItem.id, user.id, { companyId: foreignCompany.id }, { currencyCode: 'SAR', deadline: at(8).toISOString() })).rejects.toMatchObject({ status: 404 });
      const after = {
        stock: await tx.inventoryStock.findUniqueOrThrow({ where: { id: stock.id } }),
        allocations: await tx.projectAllocation.findMany({ where: { inventoryStockId: stock.id }, orderBy: { id: 'asc' } }),
        reservations: await tx.reservation.findMany({ where: { inventoryStockId: stock.id }, orderBy: { id: 'asc' } }),
        commitment: await tx.supplierQuantityCommitment.findUniqueOrThrow({ where: { id: commitment.id } }),
        orders: await tx.purchaseOrder.count({ where: { companyId: company.id } }),
        transfers: await tx.transfer.count({ where: { companyId: company.id } }),
        movements: await tx.stockMovement.count({ where: { batchId: batch.id } }),
        demand: await tx.materialDemand.findUniqueOrThrow({ where: { id: mixedDemand.id } }),
        runs: await tx.optimizationRun.count({ where: { companyId: company.id } }),
        simulations: await tx.simulationScenario.count({ where: { companyId: company.id } }),
      };
      expect(after.stock).toEqual(before.stock);
      expect(after.allocations).toEqual(before.allocations);
      expect(after.reservations).toEqual(before.reservations);
      expect(after.commitment).toEqual(before.commitment);
      expect(after.orders).toBe(before.orders);
      expect(after.transfers).toBe(before.transfers);
      expect(after.movements).toBe(before.movements);
      expect(after.demand).toEqual(before.demand);
      expect(after.runs).toBe(before.runs);
      expect(after.simulations).toBe(before.simulations);

      // Connect the persisted recommendation to a real confirmed reservation, transfer approval, dispatch, partial receipt, trace scan, notification, and analytics read.
      const transferResult = await tx.matchResult.findFirstOrThrow({ where: { requestItemId: transferItem.id }, include: { matchCandidates: { where: { proposedQuantity: { gt: 0 } }, orderBy: { rank: 'asc' } } } });
      const confirmation = await new MatchConfirmationService(transactionalClient, authorization).confirm(transferResult.id, { confirmedById: user.id }, { requestItemId: transferItem.id, lines: transferResult.matchCandidates.map((candidate) => ({ stockId: candidate.inventoryStockId, quantity: candidate.proposedQuantity })) });
      const transferReservation = confirmation.reservations[0]!;
      expect(transferReservation.quantity.toFixed(3)).toBe('3.500');
      const transferPermission = await tx.permission.upsert({ where: { code: 'approval.transfer.approve' }, update: {}, create: { code: 'approval.transfer.approve', action: 'approve', resource: 'approval' } });
      await tx.approvalWorkflow.create({ data: { companyId: company.id, name: `${name} transfer approval`, operationType: 'TRANSFER', isActive: true, approvalSteps: { create: { stepOrder: 1, name: 'Approve transfer', requiredPermissionId: transferPermission.id } } } });
      const logistics = new TransferLogisticsService(transactionalClient, authorization, new TransferRouteProvider(), new TransferSourcePlanner(), notifications);
      const shipment = await logistics.create(user.id, transferItem.id, { reservationId: transferReservation.id, quantity: '3.500' });
      expect(shipment.status).toBe('DRAFT');
      const pending = await logistics.act(user.id, shipment.id, { action: 'READY' });
      expect(pending.status).toBe('PENDING_APPROVAL');
      const approvalId = pending.approval!.id;
      const approvals = new ApprovalsService(transactionalClient, authorization, movements, new InventoryControlService(transactionalClient, authorization), notifications);
      const approvalView = await approvals.detail(approver.id, approvalId);
      const stageId = approvalView.stages[0]!.id;
      await approvals.act(approver.id, approvalId, 'decision', { decision: 'APPROVED', stepId: stageId });
      expect((await tx.transfer.findUniqueOrThrow({ where: { id: shipment.id } })).status).toBe('APPROVED');
      expect((await logistics.act(user.id, shipment.id, { action: 'READY' })).status).toBe('READY_TO_DISPATCH');
      await logistics.act(user.id, shipment.id, { action: 'DISPATCH' });
      const sourceAfterDispatch = await tx.inventoryStock.findUniqueOrThrow({ where: { id: stock.id } });
      expect(sourceAfterDispatch.usableQuantity.toFixed(3)).toBe('2.500');
      expect(await tx.stockMovement.count({ where: { referenceId: shipment.id, movementType: 'TRANSFER' } })).toBe(1);
      await logistics.act(user.id, shipment.id, { action: 'ARRIVE' });
      expect((await tx.materialDemand.findUniqueOrThrow({ where: { id: transferDemand.id } })).fulfilledQuantity.toFixed(3)).toBe('0.000');
      const firstTransferReceipt = { requestKey: randomUUID(), usableQuantity: '1.500', damagedQuantity: '0.500', notes: 'Connected lifecycle partial receipt' };
      await logistics.receipt(user.id, shipment.id, firstTransferReceipt);
      expect(await tx.materialDemand.findUniqueOrThrow({ where: { id: transferDemand.id }, select: { fulfilledQuantity: true, status: true } })).toEqual({ fulfilledQuantity: new Prisma.Decimal('1.500'), status: 'PARTIALLY_FULFILLED' });
      await logistics.receipt(user.id, shipment.id, firstTransferReceipt);
      expect((await tx.materialDemand.findUniqueOrThrow({ where: { id: transferDemand.id } })).fulfilledQuantity.toFixed(3)).toBe('1.500');
      await expect(logistics.receipt(user.id, shipment.id, { requestKey: randomUUID(), usableQuantity: '1.501', damagedQuantity: '0', notes: 'Over-receipt must not post' })).rejects.toMatchObject({ status: 409 });
      expect((await tx.materialDemand.findUniqueOrThrow({ where: { id: transferDemand.id } })).fulfilledQuantity.toFixed(3)).toBe('1.500');
      const secondTransferReceipt = { requestKey: randomUUID(), usableQuantity: '1.500', damagedQuantity: '0', notes: 'Connected lifecycle final receipt' };
      await logistics.receipt(user.id, shipment.id, secondTransferReceipt);
      expect((await tx.transfer.findUniqueOrThrow({ where: { id: shipment.id } })).status).toBe('COMPLETED');
      expect(await tx.transferReceipt.count({ where: { transferId: shipment.id } })).toBe(2);
      const destinationStock = await tx.inventoryStock.findUniqueOrThrow({ where: { batchId_locationId: { batchId: stock.batchId, locationId: destinationInventory.id } } });
      expect({ usable: destinationStock.usableQuantity.toFixed(3), damaged: destinationStock.damagedQuantity.toFixed(3), quarantined: destinationStock.quarantinedQuantity.toFixed(3) }).toEqual({ usable: '3.000', damaged: '0.500', quarantined: '0.000' });
      expect(await tx.materialDemand.findUniqueOrThrow({ where: { id: transferDemand.id }, select: { requiredQuantity: true, fulfilledQuantity: true, status: true } })).toEqual({ requiredQuantity: new Prisma.Decimal('3.500'), fulfilledQuantity: new Prisma.Decimal('3.000'), status: 'PARTIALLY_FULFILLED' });
      const codes = new TraceabilityCodesService(transactionalClient, authorization, notifications);
      const code = (await codes.generate(user.id, { items: [{ kind: 'STOCK', targetId: destinationStock.id, type: 'QR' }] })).items[0]!;
      const scanner = new TraceabilityScanService(transactionalClient, authorization, logistics, notifications);
      const beforeScan = await tx.inventoryStock.findUniqueOrThrow({ where: { id: destinationStock.id } });
      const scan = await scanner.scan(user.id, { payload: code.value, scanType: 'LOOKUP', source: 'MANUAL', requestKey: randomUUID(), locationId: destinationInventory.id });
      expect(scan.result).toBe('SUCCESS');
      expect(await tx.inventoryStock.findUniqueOrThrow({ where: { id: destinationStock.id } })).toEqual(beforeScan);
      expect(await tx.scanEvent.count({ where: { traceabilityCodeId: code.id } })).toBe(1);
      expect(await tx.notification.count({ where: { resourceId: shipment.id, eventType: 'TRANSFER_RECEIVED' } })).toBeGreaterThan(0);
      const analytics = await new ProjectAnalyticsService(transactionalClient, authorization).overview(user.id, project.id, {});
      expect(analytics.demand.fulfilled.values[0]?.value).toBe('3');

      const mixedOption = await tx.optimizationOption.findFirstOrThrow({ where: { optimizationRunId: mixed.runId, optionType: 'MIXED' }, include: { sourceLines: true } });
      const supplierLine = mixedOption.sourceLines.find((line) => line.sourceType === 'SUPPLIER_OFFER');
      expect(supplierLine?.supplierCommitmentId).toBe(commitment.id);
      expect(supplierLine?.quantity.toFixed(3)).toBe('3.250');
      const purchaseRequest = await procurement.createRequest(project.id, user.id, { demandId: mixedDemand.id, clientReference: `${name}-PR`, quantity: '3.250', optimizationOptionLineId: supplierLine!.id, justification: 'Synthetic shortage purchase from persisted optimization line' });
      expect(purchaseRequest.status).toBe('DRAFT');
      await procurement.transitionRequest(project.id, purchaseRequest.id, user.id, 'PENDING_APPROVAL');
      const approvedRequest = await procurement.transitionRequest(project.id, purchaseRequest.id, approver.id, 'APPROVED');
      expect(approvedRequest.status).toBe('APPROVED');
      const purchaseOrder = await procurement.createOrder(project.id, user.id, { purchaseRequestItemId: purchaseRequest.purchaseRequestItems[0]!.id, supplierCommitmentId: commitment.id, orderNumber: `${name}-PO`, quantity: '3.250', expectedDeliveryDate: at(12).toISOString().slice(0, 10) });
      const issuedOrder = await procurement.transitionOrder(project.id, purchaseOrder.id, user.id, 'ISSUED');
      expect(issuedOrder.status).toBe('ISSUED');
      const receiptLocation = destinationInventory;
      const supplierBatch = await tx.materialBatch.create({ data: { ownerCompanyId: company.id, supplierId: supplier.id, materialId: material.id, batchCode: `${name}-received` } });
      const requestKey = randomUUID();
      const partialReceiptInput = { requestKey, batchId: supplierBatch.id, locationId: receiptLocation.id, usable: '1.000', damaged: '0.500', quarantined: '0.500' };
      const partialReceipt = await procurement.receive(project.id, purchaseOrder.id, user.id, partialReceiptInput);
      expect(partialReceipt.receivedQuantity.toFixed(3)).toBe('2.000');
      expect((await procurement.receive(project.id, purchaseOrder.id, user.id, partialReceiptInput)).id).toBe(partialReceipt.id);
      await expect(procurement.receive(project.id, purchaseOrder.id, user.id, { ...partialReceiptInput, requestKey: randomUUID(), usable: '2.000', damaged: '0', quarantined: '0' })).rejects.toMatchObject({ status: 409 });
      expect(await tx.purchaseReceiptLine.count({ where: { purchaseOrderId: purchaseOrder.id } })).toBe(1);
      const finalReceipt = await procurement.receive(project.id, purchaseOrder.id, user.id, { requestKey: randomUUID(), batchId: supplierBatch.id, locationId: receiptLocation.id, usable: '1.000', damaged: '0.250', quarantined: '0' });
      expect(finalReceipt.receivedQuantity.toFixed(3)).toBe('1.250');
      expect((await tx.purchaseOrder.findUniqueOrThrow({ where: { id: purchaseOrder.id } })).status).toBe('RECEIVED');
      expect((await tx.purchaseRequest.findUniqueOrThrow({ where: { id: purchaseRequest.id } })).status).toBe('ORDERED');
      const receivedStock = await tx.inventoryStock.findUniqueOrThrow({ where: { batchId_locationId: { batchId: supplierBatch.id, locationId: receiptLocation.id } } });
      expect({ usable: receivedStock.usableQuantity.toFixed(3), damaged: receivedStock.damagedQuantity.toFixed(3), quarantined: receivedStock.quarantinedQuantity.toFixed(3) }).toEqual({ usable: '2.000', damaged: '0.750', quarantined: '0.500' });
      const completedDemand = await tx.materialDemand.findUniqueOrThrow({ where: { id: mixedDemand.id } });
      expect({ fulfilled: completedDemand.fulfilledQuantity.toFixed(3), status: completedDemand.status }).toEqual({ fulfilled: '2.000', status: 'PARTIALLY_FULFILLED' });
      expect(await tx.purchaseReceiptLine.count({ where: { purchaseOrderId: purchaseOrder.id } })).toBe(2);
      expect(await tx.stockMovement.count({ where: { batchId: supplierBatch.id, movementType: 'RECEIPT' } })).toBe(5);
      expect((await tx.supplierQuantityCommitment.findUniqueOrThrow({ where: { id: commitment.id } })).remainingQuantity.toFixed(3)).toBe('4.250');
      expect(await tx.notification.count({ where: { resourceId: purchaseOrder.id, eventType: 'PURCHASE_RECEIVED' } })).toBe(2);
      const purchaseTraceCode = (await codes.generate(user.id, { items: [{ kind: 'STOCK', targetId: receivedStock.id, type: 'QR' }] })).items[0]!;
      const purchaseStockBeforeScan = await tx.inventoryStock.findUniqueOrThrow({ where: { id: receivedStock.id } });
      expect((await scanner.scan(user.id, { payload: purchaseTraceCode.value, scanType: 'LOOKUP', source: 'MANUAL', requestKey: randomUUID(), locationId: receiptLocation.id })).result).toBe('SUCCESS');
      expect(await tx.inventoryStock.findUniqueOrThrow({ where: { id: receivedStock.id } })).toEqual(purchaseStockBeforeScan);
      const purchaseAnalytics = await new ProjectAnalyticsService(transactionalClient, authorization).overview(user.id, project.id, {});
      expect(purchaseAnalytics.demand.fulfilled.values[0]?.value).toBe('5');
      throw rollback;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000 })).rejects.toBe(rollback);
    expect(await db.company.count({ where: { name } })).toBe(0);
  } finally {
    await db.$disconnect();
  }
}, 45_000);
