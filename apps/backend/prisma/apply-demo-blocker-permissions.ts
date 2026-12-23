import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
const parsed = new URL(url);
if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.port !== '55432' || parsed.pathname !== '/rebuild_demo')
  throw new Error('Refusing: expected isolated local rebuild_demo on 127.0.0.1:55432');
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });

async function main() {
  const identity = await prisma.$queryRawUnsafe<Array<{ db: string; role: string }>>('select current_database() as db,current_user as role');
  if (identity[0]?.db !== 'rebuild_demo' || identity[0]?.role !== 'rebuild') throw new Error('Refusing: PostgreSQL identity mismatch');
  const company = await prisma.company.findFirst({ where: { name: 'ReBuild Demo Company' }, select: { id: true } });
  if (!company) throw new Error('Demo company not found');
  const grants: Array<{ roleCode: string; permission: string }> = [
    { roleCode: 'DEMO_PROJECT_MANAGER', permission: 'reservation.create' },
    // Transfer logistics reads destination reservations in the destination project scope.
    { roleCode: 'DEMO_PROJECT_MANAGER', permission: 'reservation.read' },
    { roleCode: 'DEMO_INVENTORY_MANAGER', permission: 'fulfillment.location.verify' },
    { roleCode: 'DEMO_APPROVAL_MANAGER', permission: 'supplier_quotation.approve' },
    { roleCode: 'DEMO_APPROVAL_MANAGER', permission: 'fulfillment.rate.approve' },
    { roleCode: 'DEMO_APPROVAL_MANAGER', permission: 'boq.approve' },
    { roleCode: 'DEMO_APPROVAL_MANAGER', permission: 'boq.read' },
    { roleCode: 'DEMO_SUPPLIER_COMPARISON', permission: 'supplier_quotation.create' },
    { roleCode: 'DEMO_SUPPLIER_COMPARISON', permission: 'fulfillment.rate.create' },
    // Procurement execution stays project-scoped; approval remains a separate role.
    { roleCode: 'DEMO_PROCUREMENT_OFFICER', permission: 'procurement.order' },
    { roleCode: 'DEMO_PROCUREMENT_OFFICER', permission: 'boq.write' },
    { roleCode: 'DEMO_PROCUREMENT_OFFICER', permission: 'procurement.issue' },
    { roleCode: 'DEMO_PROCUREMENT_OFFICER', permission: 'procurement.receive' },
    { roleCode: 'DEMO_PROCUREMENT_OFFICER', permission: 'inventory_stock.create' },
    { roleCode: 'DEMO_PROCUREMENT_OFFICER', permission: 'stock_movement.create' },
  ];
  await prisma.$transaction(async tx => {
    for (const grant of grants) {
      const role = await tx.role.findUnique({ where: { companyId_code: { companyId: company.id, code: grant.roleCode } }, select: { id: true } });
      const permission = await tx.permission.findUnique({ where: { code: grant.permission }, select: { id: true, isActive: true } });
      if (!role || !permission?.isActive) throw new Error(`Role or active permission missing: ${grant.roleCode} / ${grant.permission}`);
      await tx.rolePermission.upsert({ where: { roleId_permissionId: { roleId: role.id, permissionId: permission.id } }, create: { roleId: role.id, permissionId: permission.id }, update: {} });
    }
    // Keep location creation isolated in a role assigned only to the destination site.
    const site = await tx.site.findFirst({ where: { name: { contains: 'Commercial Building Site 1' }, project: { companyId: company.id, code: 'DEMO-COMM' } }, select: { id: true, projectId: true } });
    if (!site) throw new Error('Commercial demo destination site not found');
    const member = await tx.companyMember.findFirst({ where: { companyId: company.id, user: { email: 'demo.inventory@rebuild.demo' } }, select: { id: true } });
    if (!member) throw new Error('Inventory demo member not found');
    const locationPermission = await tx.permission.findUnique({ where: { code: 'inventory_location.create' }, select: { id: true, isActive: true } });
    const inventoryRole = await tx.role.findUnique({ where: { companyId_code: { companyId: company.id, code: 'DEMO_INVENTORY_MANAGER' } }, select: { id: true } });
    if (!inventoryRole || !locationPermission?.isActive) throw new Error('Inventory location setup role or permission missing');
    await tx.rolePermission.deleteMany({ where: { roleId: inventoryRole.id, permissionId: locationPermission.id } });
    await tx.roleAssignment.updateMany({ where: { companyMemberId: member.id, roleId: inventoryRole.id, scopeType: 'SITE', siteId: site.id, isActive: true }, data: { isActive: false } });
    const setupRole = await tx.role.upsert({
      where: { companyId_code: { companyId: company.id, code: 'DEMO_DESTINATION_LOCATION_SETUP' } },
      create: { companyId: company.id, code: 'DEMO_DESTINATION_LOCATION_SETUP', name: 'Synthetic Destination Location Setup' },
      update: {},
      select: { id: true },
    });
    await tx.rolePermission.upsert({ where: { roleId_permissionId: { roleId: setupRole.id, permissionId: locationPermission.id } }, create: { roleId: setupRole.id, permissionId: locationPermission.id }, update: {} });
    const assignedBy = await tx.roleAssignment.findFirst({ where: { companyMemberId: member.id, roleId: inventoryRole.id, scopeType: 'PROJECT' }, select: { assignedById: true } });
    if (!assignedBy) throw new Error('Inventory demo role assignment not found');
    const siteAssignment = await tx.roleAssignment.findFirst({ where: { companyMemberId: member.id, roleId: setupRole.id, scopeType: 'SITE', siteId: site.id, isActive: true }, select: { id: true } });
    if (siteAssignment) await tx.roleAssignment.update({ where: { id: siteAssignment.id }, data: { projectId: null } });
    else await tx.roleAssignment.create({ data: { companyMemberId: member.id, roleId: setupRole.id, scopeType: 'SITE', projectId: null, siteId: site.id, assignedById: assignedBy.assignedById, assignedAt: new Date(), isActive: true } });
  });
  console.log(JSON.stringify({ database: identity[0].db, databaseUser: identity[0].role, grantsApplied: grants.length }));
}

try { await main(); } finally { await prisma.$disconnect(); }
