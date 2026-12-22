import { ProjectAnalyticsService } from '../project-analytics/project-analytics.service.js';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { expect, it } from 'vitest';
import { AuthorizationService } from '../auth/authorization.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PredictiveAnalyticsService } from './predictive-analytics.service.js';
import { dayMs } from './predictive-statistics.js';

const postgres =
  process.env.RUN_FEATURE10_DB_INTEGRATION === '1' ? it : it.skip;

postgres(
  'forecasts and evaluates scoped PostgreSQL evidence without committing synthetic rows',
  async () => {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('Authorized local QA connection required');
    const target = new URL(url);
    if (
      target.protocol !== 'postgresql:' ||
      target.hostname !== '127.0.0.1' ||
      target.port !== '15437' ||
      target.pathname !== '/rebuild_feature7_qa' ||
      target.username !== 'rebuild_feature7_qa' ||
      target.search ||
      target.hash
    )
      throw new Error('Unexpected QA connection target');

    const db = new PrismaService(new ConfigService({ DATABASE_URL: url }));
    const tag = 'SYNTHETIC-F10-' + randomUUID().slice(0, 8);
    const rollback = new Error('Rollback Feature 10 synthetic rows');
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
              data: { name: tag, status: 'ACTIVE' },
            });
            const foreign = await tx.company.create({
              data: { name: tag + '-foreign', status: 'ACTIVE' },
            });
            const project = await tx.project.create({
              data: {
                companyId: company.id,
                code: tag,
                name: tag,
                status: 'ACTIVE',
              },
            });
            const otherProject = await tx.project.create({
              data: {
                companyId: foreign.id,
                code: tag,
                name: tag,
                status: 'ACTIVE',
              },
            });
            const site = await tx.site.create({
              data: { projectId: project.id, name: tag, status: 'ACTIVE' },
            });
            const user = await tx.user.create({
              data: {
                email: tag.toLowerCase() + '@example.invalid',
                passwordHash: 'synthetic-no-login',
                firstName: 'Synthetic',
                lastName: 'Feature10',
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
              data: { companyId: company.id, name: tag, code: tag },
            });
            const permission = await tx.permission.upsert({
              where: { code: 'predictive-analytics.read' },
              update: {},
              create: {
                code: 'predictive-analytics.read',
                resource: 'predictive-analytics',
                action: 'read',
              },
            });
            await tx.rolePermission.create({
              data: { roleId: role.id, permissionId: permission.id },
            });
            const analyticsRead = await tx.permission.upsert({
              where: { code: 'analytics.read' },
              update: {},
              create: {
                code: 'analytics.read',
                resource: 'analytics',
                action: 'read',
              },
            });
            await tx.rolePermission.create({
              data: { roleId: role.id, permissionId: analyticsRead.id },
            });
            await tx.roleAssignment.create({
              data: {
                companyMemberId: member.id,
                roleId: role.id,
                scopeType: 'COMPANY',
                assignedAt: new Date(),
                assignedById: user.id,
              },
            });
            const category = await tx.materialCategory.create({
              data: { code: tag, name: tag },
            });
            const material = await tx.material.create({
              data: {
                categoryId: category.id,
                code: tag,
                name: tag,
                baseUnit: 'kg',
              },
            });
            const batch = await tx.materialBatch.create({
              data: { materialId: material.id, batchCode: tag },
            });
            const location = await tx.inventoryLocation.create({
              data: { companyId: company.id, siteId: site.id },
            });
            const stock = await tx.inventoryStock.create({
              data: {
                locationId: location.id,
                batchId: batch.id,
                usableQuantity: '7.001',
              },
            });
            const end = +new Date(new Date().toISOString().slice(0, 10));
            for (const [daysAgo, quantity] of [
              [28, '2.001'],
              [27, '3'],
              [20, '3'],
              [19, '2.001'],
              [11, '5.001'],
              [6, '15.003'],
              [0, '100'],
            ] as const) {
              const createdAt = new Date(end - daysAgo * dayMs);
              await tx.materialRequest.create({
                data: {
                  companyId: company.id,
                  projectId: project.id,
                  siteId: site.id,
                  requestedById: user.id,
                  status: 'SUBMITTED',
                  priority: 'NORMAL',
                  createdAt,
                  materialRequestItems: {
                    create: {
                      materialId: material.id,
                      requestedQuantity: quantity,
                      unit: 'kg',
                    },
                  },
                },
              });
              await tx.stockMovement.create({
                data: {
                  batchId: batch.id,
                  sourceLocationId: location.id,
                  movementType: 'ISSUE',
                  performedById: user.id,
                  quantity,
                  createdAt,
                },
              });
            }
            await tx.materialRequest.create({
              data: {
                companyId: company.id,
                projectId: project.id,
                siteId: site.id,
                requestedById: user.id,
                status: 'CANCELLED',
                priority: 'NORMAL',
                createdAt: new Date(end - dayMs),
                materialRequestItems: {
                  create: {
                    materialId: material.id,
                    requestedQuantity: '999',
                    unit: 'kg',
                  },
                },
              },
            });
            for (const [index, price] of ['10', '10', '10', '30'].entries()) {
              const vendor = await tx.supplier.create({
                data: {
                  companyId: company.id,
                  name: tag + index,
                  status: 'ACTIVE',
                },
              });
              const offer = await tx.supplierMaterialOffer.create({
                data: {
                  supplierId: vendor.id,
                  materialId: material.id,
                  unitPrice: price,
                  currencyCode: 'USD',
                },
              });
              const dispatch = await tx.fulfillmentLocation.create({
                data: {
                  companyId: company.id,
                  supplierId: vendor.id,
                  latitude: '24',
                  longitude: '46',
                },
              });
              await tx.supplierQuotation.create({
                data: {
                  offerId: offer.id,
                  dispatchLocationId: dispatch.id,
                  reference: tag + index,
                  currencyCode: 'USD',
                  unit: 'kg',
                  unitPrice: price,
                  minimumQuantity: '0',
                  handlingFee: '0',
                  deliveryFee: '0',
                  deliveryIncludesTransport: true,
                  validFrom: new Date(end - dayMs),
                  validUntil: new Date(end + 2 * dayMs),
                  approvedAt: new Date(end - dayMs),
                  approvedById: user.id,
                },
              });
            }
            // Bind report reads to this transaction so the synthetic rows are never committed.
            const connection = {
              project: tx.project,
              companyMember: tx.companyMember,
              $transaction: (
                read: (client: Prisma.TransactionClient) => unknown,
              ) => read(tx),
            } as unknown as PrismaService;
            const service = new PredictiveAnalyticsService(
              connection,
              new AuthorizationService(connection),
            );
            const input = { historyWeeks: '4', materialId: material.id };
            await expect(
              service.forecast(user.id, project.id, {
                ...input,
                horizonDays: '14',
              }),
            ).resolves.toMatchObject({
              materials: [
                {
                  demand: { quantity: '10.002', evidence: { eventCount: 6 } },
                  consumption: {
                    quantity: '10.002',
                    evidence: { eventCount: 6 },
                  },
                  currentAvailableQuantity: '7.001',
                  depletion: {
                    horizonShortageQuantity: '3.001',
                    depletesWithinHorizon: true,
                  },
                },
              ],
            });
            const feature9 = new ProjectAnalyticsService(
              connection,
              new AuthorizationService(connection),
            );
            const analytics = await feature9.materials(user.id, project.id, {
              materialId: material.id,
            });
            const forecast = await service.forecast(user.id, project.id, {
              ...input,
              horizonDays: '14',
            });
            expect(analytics.currentInventory.available.values[0]?.value).toBe(
              forecast.materials[0].currentAvailableQuantity,
            );
            const result = await service.anomalies(user.id, project.id, input);
            expect(result.anomalies.map(({ type }) => type)).toEqual([
              'HIGH_QUOTED_UNIT_PRICE',
              'REQUEST_VOLUME_SPIKE',
              'STOCK_ISSUE_VOLUME_SPIKE',
            ]);
            await expect(
              service.forecast(user.id, otherProject.id, input),
            ).rejects.toMatchObject({ status: 403 });
            const stockAfter = await tx.inventoryStock.findUniqueOrThrow({
              where: { id: stock.id },
            });
            expect(stockAfter.usableQuantity.toFixed()).toBe('7.001');
            expect(
              await tx.supplierQuotation.count({
                where: { offer: { materialId: material.id } },
              }),
            ).toBe(4);
            throw rollback;
          },
          { isolationLevel: 'RepeatableRead', timeout: 25_000 },
        ),
      ).rejects.toBe(rollback);
      expect(
        await db.company.count({ where: { name: { startsWith: tag } } }),
      ).toBe(0);
    } finally {
      await db.$disconnect();
    }
  },
  35_000,
);
