import { randomBytes, randomUUID } from 'node:crypto';
import { hash } from 'argon2';
import { PrismaPg } from '@prisma/adapter-pg';
import { damagePermissions as p } from '../src/damage-waste/damage-rules.js';
import { PrismaClient } from '../src/generated/prisma/client.js';

export function damageFixtureClient(
  database: 'rebuild_matching_qa' | 'rebuild_test_db',
) {
  const url = new URL(process.env.DATABASE_URL ?? '');
  if (
    !['127.0.0.1', 'localhost'].includes(url.hostname) ||
    url.port !== '15433' ||
    url.pathname !== '/' + database
  )
    throw new Error(
      'Damage fixtures require the expected isolated ReBuild database at localhost:15433',
    );
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString: url.href }),
  });
}

const roles = {
  operator: [
    p.read,
    p.report,
    p.evidence,
    p.propose,
    p.completeRecovery,
    p.completeWaste,
    p.settings,
    'material_requests.read',
    'material_matching.run',
    'material_matching.read',
    'material_matching.confirm',
    'reservation.create',
    'reservation.read',
    'projects.read',
    'projects.update',
    'projects.closure.read',
    'inventory_stock.read',
    'stock_movement.read',
    'stock_movement.create',
    'inventory.adjust',
    'transfer.receive',
    'transfer.demo',
    'approval.request.read',
    'approval.request.cancel',
  ],
  technician: [p.read, p.evidence, p.assess, p.verifyRecovery],
  approver: [
    p.read,
    p.approveRecovery,
    'approval.request.read',
    'approval.request.decide',
    'approval.damage_disposal.approve',
    'approval.transfer.approve',
  ],
  observer: [p.read],
  'other-site': [p.read, p.report],
  'outside-company': [p.read, p.report, p.evidence],
  restricted: [],
} as const;

export async function createDamageFixture(
  db: PrismaClient,
  database: 'rebuild_matching_qa' | 'rebuild_test_db',
) {
  const [state] = await db.$queryRaw<
    { name: string }[]
  >`SELECT current_database() AS name`;
  if (state?.name !== database)
    throw new Error('Unexpected database for damage fixture');
  const label = randomUUID().slice(0, 8);
  const accounts = await Promise.all(
    Object.keys(roles).map(async (role) => {
      const password = randomBytes(18).toString('base64url');
      return {
        role: role as keyof typeof roles,
        email: `damage-${role}-${label}@example.invalid`,
        password,
        passwordHash: await hash(password),
      };
    }),
  );
  const permissions = new Map<string, string>();
  for (const code of new Set(Object.values(roles).flat())) {
    const entry = await db.permission.upsert({
      where: { code },
      update: {},
      create: {
        code,
        resource: code.split('.')[0],
        action: code.split('.').slice(1).join('.'),
      },
    });
    permissions.set(code, entry.id);
  }
  return db.$transaction(
    async (tx) => {
      const company = await tx.company.create({
        data: { name: 'Damage QA ' + label, status: 'ACTIVE' },
      });
      const other = await tx.company.create({
        data: { name: 'Damage QA external ' + label, status: 'ACTIVE' },
      });
      const project = await tx.project.create({
        data: {
          companyId: company.id,
          name: 'Harbor Tower retrofit',
          code: 'HARBOR',
          status: 'ACTIVE',
        },
      });
      const annexProject = await tx.project.create({
        data: {
          companyId: company.id,
          name: 'Civic Centre annex',
          code: 'CIVIC',
          status: 'ACTIVE',
        },
      });
      const site = await tx.site.create({
        data: {
          projectId: project.id,
          name: 'Rebar staging yard',
          status: 'ACTIVE',
          latitude: '32.067',
          longitude: '34.771',
        },
      });
      const annex = await tx.site.create({
        data: {
          projectId: annexProject.id,
          name: 'Annex receiving',
          status: 'ACTIVE',
          latitude: '32.095',
          longitude: '34.880',
        },
      });
      const location = await tx.inventoryLocation.create({
        data: { companyId: company.id, siteId: site.id },
      });
      const destination = await tx.inventoryLocation.create({
        data: { companyId: company.id, siteId: annex.id },
      });
      const users = [];
      for (const account of accounts) {
        const owner = account.role === 'outside-company' ? other : company;
        const user = await tx.user.create({
          data: {
            firstName: 'Damage QA',
            lastName: account.role,
            email: account.email,
            passwordHash: account.passwordHash,
            status: 'ACTIVE',
          },
        });
        const member = await tx.companyMember.create({
          data: { companyId: owner.id, userId: user.id, status: 'ACTIVE' },
        });
        const role = await tx.role.create({
          data: { companyId: owner.id, code: account.role, name: account.role },
        });
        await tx.rolePermission.createMany({
          data: roles[account.role].map((code) => ({
            roleId: role.id,
            permissionId: permissions.get(code)!,
          })),
        });
        const scoped = account.role === 'other-site';
        await tx.roleAssignment.create({
          data: {
            companyMemberId: member.id,
            roleId: role.id,
            scopeType: scoped ? 'SITE' : 'COMPANY',
            siteId: scoped ? annex.id : undefined,
            assignedById: user.id,
            assignedAt: new Date(),
          },
        });
        users.push({
          role: account.role,
          email: account.email,
          password: account.password,
          id: user.id,
        });
      }
      const actor = users.find((user) => user.role === 'operator')!.id;
      const category = await tx.materialCategory.create({
        data: { code: 'DWQA-' + label, name: 'Structural and site materials' },
      });
      const steel = await tx.material.create({
        data: {
          categoryId: category.id,
          code: 'B500-QA-' + label,
          name: 'B500B reinforcing steel',
          baseUnit: 'kg',
        },
      });
      const panels = await tx.material.create({
        data: {
          categoryId: category.id,
          code: 'PLY-QA-' + label,
          name: 'Plywood formwork panels',
          baseUnit: 'pieces',
        },
      });
      const stock = [];
      for (const [code, material, amount, target] of [
        ['A-STEEL-' + label, steel, '100', location],
        ['B-RESERVE-' + label, steel, '100', location],
        ['C-TRANSFER-' + label, steel, '100', location],
        ['E-PANELS-' + label, panels, '40', destination],
      ] as const) {
        const batch = await tx.materialBatch.create({
          data: {
            materialId: material.id,
            ownerCompanyId: company.id,
            batchCode: code,
          },
        });
        const row = await tx.inventoryStock.create({
          data: {
            batchId: batch.id,
            locationId: target.id,
            usableQuantity: amount,
          },
        });
        stock.push(row);
        await tx.stockMovement.create({
          data: {
            batchId: batch.id,
            destinationLocationId: target.id,
            movementType: 'RECEIPT',
            condition: 'usable',
            quantity: amount,
            performedById: actor,
            referenceId: row.id,
            reason: 'Isolated demonstration opening balance',
          },
        });
      }
      const request = await tx.materialRequest.create({
        data: {
          requestedById: actor,
          projectId: annexProject.id,
          companyId: company.id,
          siteId: annex.id,
          status: 'SUBMITTED',
          priority: 'HIGH',
          notes: 'Civic Centre reinforcing steel replenishment',
        },
      });
      const item = await tx.materialRequestItem.create({
        data: {
          requestId: request.id,
          materialId: steel.id,
          requestedQuantity: 80,
          unit: 'kg',
        },
      });
      const reservation = await tx.reservation.create({
        data: {
          requestItemId: item.id,
          inventoryStockId: stock[1].id,
          quantity: 80,
          status: 'ACTIVE',
          reservedById: actor,
          reservedAt: new Date(),
        },
      });
      const transport =
        database === 'rebuild_matching_qa'
          ? await tx.materialRequest.create({
              data: {
                requestedById: actor,
                projectId: annexProject.id,
                companyId: company.id,
                siteId: annex.id,
                status: 'SUBMITTED',
                priority: 'NORMAL',
                notes: 'Annex reinforcing steel shipment',
                materialRequestItems: {
                  create: {
                    materialId: steel.id,
                    requestedQuantity: 12,
                    unit: 'kg',
                  },
                },
              },
              include: { materialRequestItems: true },
            })
          : null;
      if (transport)
        await tx.reservation.create({
          data: {
            requestItemId: transport.materialRequestItems[0].id,
            inventoryStockId: stock[2].id,
            quantity: 12,
            status: 'ACTIVE',
            reservedById: actor,
            reservedAt: new Date(),
          },
        });
      for (const [operationType, title, permission] of [
        [
          'DAMAGE_DISPOSAL',
          'QA waste authorization',
          'approval.damage_disposal.approve',
        ],
        ['TRANSFER', 'QA shipment authorization', 'approval.transfer.approve'],
      ] as const) {
        await tx.approvalWorkflow.create({
          data: {
            companyId: company.id,
            name: title,
            operationType,
            isActive: true,
            approvalSteps: {
              create: {
                stepOrder: 1,
                name: 'Review handling and authorize removal',
                minimumApprovals: 1,
                isRequired: true,
                requiredPermissionId: permissions.get(permission)!,
              },
            },
          },
        });
      }
      await tx.damageAlertSettings.create({
        data: { companyId: company.id, repeatCount: 2 },
      });
      return {
        company,
        project,
        annexProject,
        site,
        annex,
        location,
        destination,
        users,
        stock,
        request,
        item,
        reservation,
        transport,
      };
    },
    { timeout: 30000 },
  );
}
