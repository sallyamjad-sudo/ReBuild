
import { randomUUID } from 'node:crypto';

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { approvalCodes } from '../src/approvals/approval-permissions.js';
import { damagePermissions } from '../src/damage-waste/damage-rules.js';
import { tracePermissions } from '../src/traceability/traceability-policy.js';

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error('DATABASE_URL is required');
}

const prisma = new PrismaClient({
  adapter: new PrismaPg({
    connectionString: databaseUrl,
  }),
});

const permissions = [
  ...Object.values(tracePermissions).map(code => ({
    code, resource: 'traceability', action: code.slice('traceability.'.length),
    description: `Traceability permission: ${code}`,
  })),
  ...Object.values(damagePermissions).map(code => ({
    code, resource: 'damage', action: code.slice('damage.'.length),
    description: `Damage & Waste permission: ${code}`,
  })),
  { code: 'transfer.drive', resource: 'transfer', action: 'drive', description: 'Operate assigned shipments' },
  { code: 'transfer.receive', resource: 'transfer', action: 'receive', description: 'Verify and receive deliveries at authorized sites' },
  { code: 'transfer.demo', resource: 'transfer', action: 'demo', description: 'Run approved logistics simulations' },
  { code: 'supplier_quotation.create', resource: 'supplier_quotation', action: 'create', description: 'Create or revise unapproved supplier quotation terms' },
  { code: 'supplier_quotation.approve', resource: 'supplier_quotation', action: 'approve', description: 'Approve validated supplier quotations' },
  { code: 'fulfillment.location.verify', resource: 'fulfillment_location', action: 'verify', description: 'Verify fulfillment coordinates for scoped project locations' },
  { code: 'fulfillment.rate.create', resource: 'fulfillment_rate', action: 'create', description: 'Create unapproved transport rate terms' },
  { code: 'fulfillment.rate.approve', resource: 'fulfillment_rate', action: 'approve', description: 'Approve validated transport rate terms' },
  ...approvalCodes.map((code) => ({
    code,
    resource: 'approval',
    action: code.slice('approval.'.length),
    description: `Approval workspace permission: ${code}`,
  })),
  { code: 'inventory.adjust', resource: 'inventory', action: 'adjust', description: 'Adjust inventory condition balances' },
  { code: 'inventory.threshold.manage', resource: 'inventory', action: 'threshold.manage', description: 'Configure stock thresholds within authorized locations' },
  { code: 'inventory.inspection.read', resource: 'inventory', action: 'inspection.read', description: 'Read physical inventory counts' },
  { code: 'inventory.inspection.count', resource: 'inventory', action: 'inspection.count', description: 'Record physical inventory counts' },
  { code: 'inventory.inspection.review', resource: 'inventory', action: 'inspection.review', description: 'Resolve physical inventory counts' },
  { code: 'inventory.catalog.manage', resource: 'inventory', action: 'catalog.manage', description: 'Manage the shared material catalog as a deployment-designated administrator' },
  { code: 'material_batches.read', resource: 'material_batches', action: 'read', description: 'View company material batches' },
  { code: 'material_batches.create', resource: 'material_batches', action: 'create', description: 'Register a company material batch' },
  { code: 'material_batches.update', resource: 'material_batches', action: 'update', description: 'Update authorized batch metadata' },
  { code: 'companies.read', resource: 'companies', action: 'read', description: 'View authorized companies' },
  { code: 'companies.update', resource: 'companies', action: 'update', description: 'Edit an authorized company' },
  { code: 'companies.status.manage', resource: 'companies', action: 'status.manage', description: 'Suspend an authorized company' },
  { code: 'projects.read', resource: 'projects', action: 'read', description: 'View authorized projects' },
  { code: 'projects.create', resource: 'projects', action: 'create', description: 'Create projects within a company' },
  { code: 'projects.update', resource: 'projects', action: 'update', description: 'Edit project information' },
  { code: 'projects.transition', resource: 'projects', action: 'transition', description: 'Change project lifecycle status' },
  { code: 'projects.archive', resource: 'projects', action: 'archive', description: 'Archive closed projects' },
  { code: 'projects.activity.read', resource: 'projects', action: 'activity.read', description: 'View project audit history' },
  { code: 'projects.closure.read', resource: 'projects', action: 'closure.read', description: 'Inspect project closure obligations' },
  { code: 'projects.sites.read', resource: 'projects', action: 'sites.read', description: 'View authorized sites' },
  { code: 'projects.sites.manage', resource: 'projects', action: 'sites.manage', description: 'Manage authorized sites' },
  { code: 'projects.warehouses.read', resource: 'projects', action: 'warehouses.read', description: 'View authorized warehouses' },
  { code: 'projects.warehouses.manage', resource: 'projects', action: 'warehouses.manage', description: 'Manage authorized warehouses' },
  { code: 'projects.team.read', resource: 'projects', action: 'team.read', description: 'View scoped project assignments' },
  { code: 'projects.team.manage', resource: 'projects', action: 'team.manage', description: 'Manage permitted team assignments' },
  { code: 'material_requests.cancel', resource: 'material_requests', action: 'cancel', description: 'Cancel an open request after settlement' },
  { code: 'boq.read', resource: 'boq', action: 'read', description: 'read boq records' },
  { code: 'boq.write', resource: 'boq', action: 'write', description: 'write boq records' },
  { code: 'boq.approve', resource: 'boq', action: 'approve', description: 'approve boq records' },
  { code: 'procurement.read', resource: 'procurement', action: 'read', description: 'read procurement records' },
  { code: 'procurement.write', resource: 'procurement', action: 'write', description: 'write procurement records' },
  { code: 'procurement.approve', resource: 'procurement', action: 'approve', description: 'approve procurement records' },
  { code: 'procurement.order', resource: 'procurement', action: 'order', description: 'order procurement records' },
  { code: 'procurement.receive', resource: 'procurement', action: 'receive', description: 'Post verified purchase receipts' },
  { code: 'procurement.issue', resource: 'procurement', action: 'issue', description: 'issue procurement records' },
  { code: 'documents.read', resource: 'documents', action: 'read', description: 'read documents records' },
  { code: 'documents.write', resource: 'documents', action: 'write', description: 'write documents records' },
  { code: 'predictive-analytics.read', resource: 'predictive-analytics', action: 'read', description: 'Read project forecasts and anomalies' },
  { code: 'analytics.read', resource: 'analytics', action: 'read', description: 'Read project analytics' },
  { code: 'supplier-intelligence.read', resource: 'supplier-intelligence', action: 'read', description: 'Read scoped supplier intelligence' },
  { code: 'optimization.read', resource: 'optimization', action: 'read', description: 'Read transfer and purchase recommendations' },
  { code: 'optimization.run', resource: 'optimization', action: 'run', description: 'Generate transfer and purchase recommendations' },
  // Surplus, Shortage & Demand permissions
  {
    code: 'surplus_shortage.read',
    resource: 'surplus_shortage',
    action: 'read',
    description: 'View surplus and shortage assessments',
  },
  {
    code: 'surplus_shortage.create',
    resource: 'surplus_shortage',
    action: 'create',
    description: 'Create surplus and shortage assessments',
  },
  // Material Requests permissions
  {
    code: 'material_requests.read',
    resource: 'material_requests',
    action: 'read',
    description: 'View material requests',
  },
  {
    code: 'material_requests.create',
    resource: 'material_requests',
    action: 'create',
    description: 'Create material requests',
  },
  {
    code: 'material_requests.update',
    resource: 'material_requests',
    action: 'update',
    description: 'Update material requests and items',
  },
  {
    code: 'material_requests.submit',
    resource: 'material_requests',
    action: 'submit',
    description: 'Submit material requests',
  },

  // Material Matching permissions
  {
    code: 'material_matching.read',
    resource: 'material_matching',
    action: 'read',
    description: 'View material matching results',
  },
  {
    code: 'material_matching.run',
    resource: 'material_matching',
    action: 'run',
    description: 'Run intelligent material matching',
  },
  {
    code: 'material_matching.confirm',
    resource: 'material_matching',
    action: 'confirm',
    description: 'Confirm material matches and create reservations',
  },

  // Inventory Stock permissions
  {
    code: 'inventory_stock.read',
    resource: 'inventory_stock',
    action: 'read',
    description: 'View authorized inventory stock',
  },
  {
    code: 'inventory_stock.create',
    resource: 'inventory_stock',
    action: 'create',
    description: 'Create inventory stock records',
  },

  // Inventory Locations permissions
  {
    code: 'inventory_location.read',
    resource: 'inventory_location',
    action: 'read',
    description: 'View authorized inventory locations',
  },
  {
    code: 'inventory_location.create',
    resource: 'inventory_location',
    action: 'create',
    description: 'Create inventory locations',
  },
  {
    code: 'inventory_location.update',
    resource: 'inventory_location',
    action: 'update',
    description: 'Update inventory locations',
  },
  {
    code: 'inventory_location.delete',
    resource: 'inventory_location',
    action: 'delete',
    description: 'Delete inventory locations',
  },

  // Stock Movements permissions
  {
    code: 'stock_movement.read',
    resource: 'stock_movement',
    action: 'read',
    description: 'View authorized stock movements',
  },
  {
    code: 'stock_movement.create',
    resource: 'stock_movement',
    action: 'create',
    description: 'Create authorized stock movements',
  },

  // Reservations permissions
  {
    code: 'reservation.read',
    resource: 'reservation',
    action: 'read',
    description: 'View authorized reservations',
  },
  {
    code: 'reservation.create',
    resource: 'reservation',
    action: 'create',
    description: 'Create authorized reservations',
  },
  {
    code: 'reservation.close',
    resource: 'reservation',
    action: 'close',
    description: 'Release or cancel authorized reservations',
  },

  // Project Allocations permissions
  {
    code: 'project_allocation.read',
    resource: 'project_allocation',
    action: 'read',
    description: 'View authorized project allocations',
  },
  {
    code: 'project_allocation.create',
    resource: 'project_allocation',
    action: 'create',
    description: 'Create authorized project allocations',
  },
  {
    code: 'project_allocation.update',
    resource: 'project_allocation',
    action: 'update',
    description: 'Update authorized project allocations',
  },
  {
    code: 'project_allocation.delete',
    resource: 'project_allocation',
    action: 'delete',
    description: 'Delete authorized project allocations',
  },
];

async function main() {
  console.log('Starting ReBuild database seed...');

  for (const permission of permissions) {
    await prisma.permission.upsert({
      where: {
        code: permission.code,
      },
      update: {
        resource: permission.resource,
        action: permission.action,
        description: permission.description,
      },
      create: {
        id: randomUUID(),
        ...permission,
        isActive: true,
      },
    });
  }

  console.log(
    `Successfully seeded ${permissions.length} permissions.`,
  );
}

main()
  .catch((error: unknown) => {
    console.error('Database seed failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
