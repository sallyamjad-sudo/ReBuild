import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { expect, it } from 'vitest';
import { AuthorizationService } from '../auth/authorization.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ProjectAnalyticsService } from './project-analytics.service.js';

const integration =
  process.env.RUN_FEATURE9_DB_INTEGRATION === '1' ? it : it.skip;

integration(
  'reads project analytics from PostgreSQL and rolls back all synthetic fixtures',
  async () => {
    const raw = process.env.DATABASE_URL;
    if (!raw)
      throw new Error('An authorized loopback QA connection is required');
    const target = new URL(raw);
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
    const db = new PrismaService(new ConfigService({ DATABASE_URL: raw }));
    const name = 'SYNTHETIC-F9-' + randomUUID().slice(0, 8);
    const rollback = new Error('Roll back analytics fixtures');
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
      await expect(
        db.$transaction(
          async (tx) => {
            const company = await tx.company.create({
              data: { name, status: 'ACTIVE' },
            });
            const project = await tx.project.create({
              data: {
                companyId: company.id,
                code: name,
                name,
                status: 'ACTIVE',
              },
            });
            const other = await tx.project.create({
              data: {
                companyId: company.id,
                code: name + '-other',
                name,
                status: 'ACTIVE',
              },
            });
            const user = await tx.user.create({
              data: {
                email: name.toLowerCase() + '@example.invalid',
                passwordHash: 'synthetic-no-login',
                firstName: 'Synthetic',
                lastName: 'Feature9',
                status: 'ACTIVE',
              },
            });
            const member = await tx.companyMember.create({
              data: {
                companyId: company.id,
                userId: user.id,
                status: 'ACTIVE',
              },
            });
            const role = await tx.role.create({
              data: { companyId: company.id, name, code: name },
            });
            const permission = await tx.permission.upsert({
              where: { code: 'analytics.read' },
              update: {},
              create: {
                code: 'analytics.read',
                action: 'read',
                resource: 'analytics',
              },
            });
            await tx.rolePermission.create({
              data: { roleId: role.id, permissionId: permission.id },
            });
            await tx.roleAssignment.create({
              data: {
                companyMemberId: member.id,
                roleId: role.id,
                scopeType: 'PROJECT',
                projectId: project.id,
                assignedAt: new Date(),
                assignedById: user.id,
              },
            });
            const category = await tx.materialCategory.create({
              data: { name, code: name },
            });
            const material = await tx.material.create({
              data: {
                categoryId: category.id,
                name,
                code: name,
                baseUnit: 'kg',
              },
            });
            const date = new Date('2026-11-01T00:00:00.000Z');
            const demand = (
              projectId: string,
              requiredQuantity: string,
              createdAt: Date,
            ) =>
              tx.materialDemand.create({
                data: {
                  companyId: company.id,
                  projectId,
                  materialId: material.id,
                  requiredQuantity,
                  fulfilledQuantity: '1.002',
                  source: 'MANUAL',
                  status: 'PARTIALLY_FULFILLED',
                  createdAt,
                },
              });
            await demand(project.id, '5.001', date);
            await demand(
              project.id,
              '100',
              new Date('2026-11-02T00:00:00.000Z'),
            );
            await demand(other.id, '100', date);
            const supplier = await tx.supplier.create({
              data: { companyId: company.id, name, status: 'ACTIVE' },
            });
            const order = await tx.purchaseOrder.create({
              data: {
                companyId: company.id,
                projectId: project.id,
                supplierId: supplier.id,
                orderNumber: name,
                status: 'PARTIALLY_RECEIVED',
                currencyCode: 'USD',
                issuedAt: date,
              },
            });
            const line = await tx.purchaseOrderItem.create({
              data: {
                purchaseOrderId: order.id,
                materialId: material.id,
                unit: 'kg',
                unitPrice: '1.21',
                orderedQuantity: '5.001',
              },
            });
            const batch = await tx.materialBatch.create({
              data: {
                materialId: material.id,
                supplierId: supplier.id,
                batchCode: name,
              },
            });
            await tx.purchaseReceiptLine.create({
              data: {
                purchaseOrderItemId: line.id,
                materialBatchId: batch.id,
                receivedById: user.id,
                receivedQuantity: '2.002',
                receivedAt: date,
              },
            });
            const warehouse = await tx.warehouse.create({
              data: {
                name,
                companyId: company.id,
                projectId: project.id,
                warehouseType: 'PROJECT',
              },
            });
            const location = await tx.inventoryLocation.create({
              data: { companyId: company.id, warehouseId: warehouse.id },
            });
            const stock = await tx.inventoryStock.create({
              data: {
                batchId: batch.id,
                locationId: location.id,
                usableQuantity: '8.001',
              },
            });
            await tx.projectAllocation.create({
              data: {
                projectId: project.id,
                inventoryStockId: stock.id,
                quantity: '3.001',
              },
            });
            await tx.wasteRecord.create({
              data: {
                inventoryStockId: stock.id,
                wasteType: 'RECYCLING',
                status: 'COMPLETED',
                quantity: '0.125',
                recordedById: user.id,
                completedAt: date,
              },
            });

            // Reuse the outer transaction so assertions see the synthetic rows without committing them.
            const client = {
              project: tx.project,
              companyMember: tx.companyMember,
              $transaction: (
                read: (connection: Prisma.TransactionClient) => unknown,
              ) => read(tx),
            } as unknown as PrismaService;
            const service = new ProjectAnalyticsService(
              client,
              new AuthorizationService(client),
            );
            const filter = {
              from: '2026-11-01',
              to: '2026-11-02',
              materialId: material.id,
            };
            await expect(
              service.overview(user.id, project.id, filter),
            ).resolves.toMatchObject({
              demand: {
                required: { values: [{ value: '5.001' }] },
                remaining: { values: [{ value: '3.999' }] },
              },
              currentInventory: { available: { values: [{ value: '5' }] } },
              procurement: {
                orderedValue: { values: [{ value: '6.05121', unit: 'USD' }] },
                received: { values: [{ value: '2.002' }] },
              },
            });
            await expect(
              service.sustainability(user.id, project.id, filter),
            ).resolves.toMatchObject({
              waste: {
                values: [
                  { value: '0.125', dimensions: { wasteType: 'RECYCLING' } },
                ],
              },
              carbonSavings: { status: 'NOT_MEASURABLE' },
            });
            await expect(
              service.materials(user.id, other.id, filter),
            ).rejects.toMatchObject({ status: 403 });
            expect(
              (
                await tx.inventoryStock.findUniqueOrThrow({
                  where: { id: stock.id },
                })
              ).usableQuantity.toFixed(),
            ).toBe('8.001');
            throw rollback;
          },
          { isolationLevel: 'RepeatableRead', timeout: 25_000 },
        ),
      ).rejects.toBe(rollback);
      expect(await db.company.count({ where: { name } })).toBe(0);
    } finally {
      await db.$disconnect();
    }
  },
  35_000,
);
