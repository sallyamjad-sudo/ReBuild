import { randomUUID } from 'node:crypto';
import { hash } from 'argon2';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { accessCodes } from '../src/inventory/inventory-scope.js';
import { requireQaDatabaseUrl, verifyQaDatabaseIdentity } from './qa-database-safety.js';

export function verifyInventoryTestUrl(value: string | undefined) {
  if (!value || value !== requireQaDatabaseUrl())
    throw new Error('Inventory fixtures require the explicit isolated QA URL');
  return value;
}

export async function createInventoryFixture(
  db: PrismaClient,
  password: string,
  demo = false,
) {
  verifyInventoryTestUrl(process.env.DATABASE_URL);
  await verifyQaDatabaseIdentity(db);
  const [database] = await db.$queryRaw<
    { name: string }[]
  >`SELECT current_database() AS name`;
  if (database?.name !== process.env.REBUILD_QA_DATABASE_NAME)
    throw new Error('Unexpected database');
  const label = randomUUID().slice(0, 8);
  const passwordHash = await hash(password);
  const codes = [
    ...accessCodes,
    'reservation.create',
    'projects.read',
    'projects.closure.read',
  ];
  for (const code of codes)
    await db.permission.upsert({
      where: { code },
      update: {},
      create: {
        code,
        action: 'test',
        resource: 'inventory',
        description: 'Inventory fixture permission',
      },
    });

  return db.$transaction(
    async (tx) => {
      const companyA = await tx.company.create({
        data: { name: `Inventory Demo ${label}`, status: 'ACTIVE' },
      });
      const companyB = await tx.company.create({
        data: { name: `Other Company ${label}`, status: 'ACTIVE' },
      });
      const project = async (companyId: string, code: string, name: string) =>
        tx.project.create({
          data: { companyId, code, name, status: 'ACTIVE' },
        });
      const tower = await project(companyA.id, 'TWR', 'Harbor Tower');
      const civic = await project(companyA.id, 'CVC', 'Civic Centre');
      const foreign = await project(
        companyB.id,
        'FOR',
        'Other Company Project',
      );
      const site = async (
        projectId: string,
        name: string,
        latitude?: string,
        longitude?: string,
      ) =>
        tx.site.create({
          data: { projectId, name, status: 'ACTIVE', latitude, longitude },
        });
      const towerSite = await site(
        tower.id,
        'Harbor East Site',
        '32.067',
        '34.771',
      );
      const towerAnnex = await site(tower.id, 'Harbor Annex');
      const civicSite = await site(civic.id, 'Civic Site', '32.085', '34.800');
      const remoteSite = await site(
        foreign.id,
        'Other Company Site',
        '30.102',
        '34.300',
      );
      const central = await tx.warehouse.create({
        data: {
          companyId: companyA.id,
          warehouseType: 'CENTRAL',
          name: 'Central Distribution',
          latitude: '32.081',
          longitude: '34.776',
        },
      });
      const warehouse = await tx.warehouse.create({
        data: {
          companyId: companyA.id,
          projectId: tower.id,
          warehouseType: 'PROJECT',
          name: 'Harbor Project Warehouse',
          latitude: '32.070',
          longitude: '34.772',
        },
      });
      const local = async (
        companyId: string,
        links: { siteId: string } | { warehouseId: string },
      ) =>
        tx.inventoryLocation.create({
          data: { companyId, ...links },
        });
      const east = await local(companyA.id, { siteId: towerSite.id });
      const annex = await local(companyA.id, { siteId: towerAnnex.id });
      const civicLocation = await local(companyA.id, { siteId: civicSite.id });
      const remote = await local(companyB.id, { siteId: remoteSite.id });
      const centralLocation = await local(companyA.id, {
        warehouseId: central.id,
      });
      const projectWarehouse = await local(companyA.id, {
        warehouseId: warehouse.id,
      });
      const category = await tx.materialCategory.create({
        data: { name: 'Concrete & aggregate', code: `INV-CAT-${label}` },
      });
      const material = async (code: string, name: string, baseUnit: string) =>
        tx.material.create({
          data: {
            categoryId: category.id,
            code: `${code}-${label}`,
            name,
            baseUnit,
          },
        });
      const cement = await material('CEM', 'Portland cement', 'kg');
      const block = await material('BLK', 'Concrete block', 'pcs');
      const gravel = await material('GRV', 'Washed aggregate', 'kg');
      const date = (days: number) =>
        new Date(
          Math.floor(Date.now() / 86400000) * 86400000 + days * 86400000,
        );
      const batch = async (
        materialId: string,
        ownerCompanyId: string,
        batchCode: string,
        receipt?: Date,
        expiresAt?: Date,
      ) =>
        tx.materialBatch.create({
          data: {
            materialId,
            ownerCompanyId,
            batchCode,
            receivedAt: receipt,
            expiresAt,
          },
        });
      const early = await batch(
        cement.id,
        companyA.id,
        'CEM-101',
        date(-60),
        date(45),
      );
      const later = await batch(
        cement.id,
        companyA.id,
        'CEM-102',
        date(-15),
        date(5),
      );
      const expired = await batch(
        cement.id,
        companyA.id,
        'CEM-EXPIRED',
        date(-100),
        date(-1),
      );
      const noDate = await batch(cement.id, companyA.id, 'CEM-UNDATED');
      const today = await batch(
        cement.id,
        companyA.id,
        'CEM-TODAY',
        date(-10),
        date(0),
      );
      const unopened = await batch(cement.id, companyA.id, 'CEM-OPEN');
      const blocks = await batch(block.id, companyA.id, 'BLOCK-204', date(-10));
      const foreignBatch = await batch(
        cement.id,
        companyB.id,
        'FOREIGN-CONFIDENTIAL',
      );
      const stock = async (
        batchId: string,
        locationId: string,
        usableQuantity: string,
        quarantinedQuantity = '0',
        damagedQuantity = '0',
      ) =>
        tx.inventoryStock.create({
          data: {
            batchId,
            locationId,
            usableQuantity,
            quarantinedQuantity,
            damagedQuantity,
          },
        });
      const protectedStock = await stock(
        early.id,
        east.id,
        '10.500',
        '2.25',
        '0.25',
      );
      const warehouseStock = await stock(later.id, projectWarehouse.id, '7');
      const undatedStock = await stock(noDate.id, annex.id, '3');
      const expiredStock = await stock(expired.id, centralLocation.id, '8');
      const todayStock = await stock(today.id, civicLocation.id, '1');
      const blockStock = await stock(blocks.id, centralLocation.id, '25');
      const foreignStock = await stock(foreignBatch.id, remote.id, '900');

      const readCodes: string[] = [
        'inventory_stock.read',
        'stock_movement.read',
        'inventory.inspection.read',
      ];
      async function identity(
        name: string,
        selectedCodes: string[],
        siteId?: string,
        expiresAt?: Date,
      ) {
        const user = await tx.user.create({
          data: {
            firstName: name,
            lastName: 'Inventory',
            email: `${name.toLowerCase()}-${label}@inventory-demo.invalid`,
            passwordHash,
            status: 'ACTIVE',
          },
        });
        const role = await tx.role.create({
          data: {
            companyId: companyA.id,
            name,
            code: name,
            isSystemRole: true,
          },
        });
        const membership = await tx.companyMember.create({
          data: { companyId: companyA.id, userId: user.id, status: 'ACTIVE' },
        });
        const selected = await tx.permission.findMany({
          where: { code: { in: selectedCodes } },
          select: { id: true },
        });
        await tx.rolePermission.createMany({
          data: selected.map(({ id }) => ({
            roleId: role.id,
            permissionId: id,
          })),
        });
        const grant = await tx.roleAssignment.create({
          data: {
            companyMemberId: membership.id,
            roleId: role.id,
            scopeType: siteId ? 'SITE' : 'COMPANY',
            siteId,
            assignedById: user.id,
            assignedAt: new Date(),
            expiresAt,
          },
        });
        return { user, role, membership, grant };
      }
      const admin = await identity('Manager', [...codes]);
      const reader = await identity('Reader', readCodes, towerSite.id);
      const counter = await identity(
        'Counter',
        [...readCodes, 'inventory.inspection.count'],
        towerSite.id,
      );
      const expiredReader = await identity(
        'Expired',
        readCodes,
        undefined,
        date(-1),
      );
      const allocation = await tx.projectAllocation.create({
        data: {
          inventoryStockId: protectedStock.id,
          projectId: tower.id,
          quantity: '4.5',
        },
      });
      const request = await tx.materialRequest.create({
        data: {
          companyId: companyA.id,
          projectId: tower.id,
          siteId: towerSite.id,
          requestedById: admin.user.id,
          priority: 'NORMAL',
          status: 'SUBMITTED',
        },
      });
      const item = await tx.materialRequestItem.create({
        data: {
          requestId: request.id,
          materialId: cement.id,
          requestedQuantity: '100',
          unit: 'kg',
        },
      });
      await tx.reservation.createMany({
        data: [
          {
            inventoryStockId: protectedStock.id,
            requestItemId: item.id,
            projectAllocationId: allocation.id,
            quantity: '3.25',
            status: 'ACTIVE',
            reservedById: admin.user.id,
            reservedAt: date(-5),
          },
          {
            inventoryStockId: protectedStock.id,
            requestItemId: item.id,
            quantity: '0.125',
            status: 'ACTIVE',
            reservedById: admin.user.id,
            reservedAt: date(-5),
            expiresAt: date(-1),
          },
        ],
      });
      await tx.inventoryStockThreshold.createMany({
        data: [
          { materialId: gravel.id, locationId: east.id, minimumQuantity: '12' },
          { materialId: cement.id, locationId: east.id, minimumQuantity: '7' },
        ],
      });
      await tx.stockMovement.createMany({
        data: [
          {
            batchId: early.id,
            destinationLocationId: east.id,
            quantity: '10.5',
            movementType: 'RECEIPT',
            performedById: admin.user.id,
            createdAt: date(-60),
          },
          {
            batchId: later.id,
            destinationLocationId: projectWarehouse.id,
            quantity: '7',
            movementType: 'RECEIPT',
            performedById: admin.user.id,
            createdAt: date(-15),
          },
          {
            batchId: early.id,
            sourceLocationId: east.id,
            destinationLocationId: annex.id,
            quantity: '1',
            movementType: 'TRANSFER',
            performedById: admin.user.id,
            createdAt: date(-10),
          },
        ],
      });
      if (demo)
        await tx.inventoryInspection.create({
          data: {
            inventoryStockId: warehouseStock.id,
            inspectedById: admin.user.id,
            inspectionType: 'STOCK_COUNT',
            inspectedAt: new Date(),
            status: 'REQUIRES_REVIEW',
            stockRevision: 0,
            recordedQuantity: '7',
            observedQuantity: '7',
            recordedConditions: {
              usableQuantity: '7',
              quarantinedQuantity: '0',
              damagedQuantity: '0',
            },
            observedConditions: {
              usableQuantity: '6',
              quarantinedQuantity: '1',
              damagedQuantity: '0',
            },
            conditionNotes: 'One bag requires inspection.',
          },
        });
      return {
        label,
        companyA,
        companyB,
        category,
        cement,
        block,
        gravel,
        tower,
        towerSite,
        civic,
        east,
        annex,
        centralLocation,
        projectWarehouse,
        remote,
        early,
        later,
        unopened,
        foreignBatch,
        protectedStock,
        warehouseStock,
        undatedStock,
        expiredStock,
        todayStock,
        blockStock,
        foreignStock,
        admin,
        reader,
        counter,
        expiredReader,
        item,
      };
    },
    { timeout: 30000 },
  );
}

export type InventoryFixture = Awaited<
  ReturnType<typeof createInventoryFixture>
>;

export async function removeInventoryFixture(
  db: PrismaClient,
  fixture: InventoryFixture,
) {
  const companyIds = [fixture.companyA.id, fixture.companyB.id];
  const users = [
    fixture.admin,
    fixture.reader,
    fixture.counter,
    fixture.expiredReader,
  ];
  const companyId = { in: companyIds };
  const stock = { location: { companyId } };
  await db.$transaction(
    async (tx) => {
      await tx.auditLog.deleteMany({ where: { companyId } });
      await tx.inventoryInspection.deleteMany({
        where: { inventoryStock: stock },
      });
      await tx.reservation.deleteMany({ where: { inventoryStock: stock } });
      await tx.projectAllocation.deleteMany({
        where: { inventoryStock: stock },
      });
      await tx.stockMovement.deleteMany({
        where: {
          OR: [
            { sourceLocation: { companyId } },
            { destinationLocation: { companyId } },
          ],
        },
      });
      await tx.inventoryStock.deleteMany({ where: stock });
      await tx.inventoryStockThreshold.deleteMany({
        where: { location: { companyId } },
      });
      await tx.materialBatch.deleteMany({
        where: { ownerCompanyId: companyId },
      });
      await tx.materialRequestItem.deleteMany({
        where: { request: { companyId } },
      });
      await tx.materialRequest.deleteMany({ where: { companyId } });
      await tx.roleAssignment.deleteMany({
        where: { companyMember: { companyId } },
      });
      await tx.rolePermission.deleteMany({ where: { role: { companyId } } });
      await tx.role.deleteMany({ where: { companyId } });
      await tx.companyMember.deleteMany({ where: { companyId } });
      await tx.inventoryLocation.deleteMany({ where: { companyId } });
      await tx.warehouse.deleteMany({ where: { companyId } });
      await tx.site.deleteMany({ where: { project: { companyId } } });
      await tx.project.deleteMany({ where: { companyId } });
      await tx.material.deleteMany({
        where: { categoryId: fixture.category.id },
      });
      await tx.materialCategory.delete({ where: { id: fixture.category.id } });
      await tx.company.deleteMany({ where: { id: companyId } });
      await tx.user.deleteMany({
        where: { id: { in: users.map(({ user }) => user.id) } },
      });
    },
    { timeout: 30000 },
  );
}
