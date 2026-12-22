import { approvalPermissions } from '../approvals/approval-permissions.js';
import { permissions as project } from '../projects/project-permissions.js';
import { logisticsPermissions as logistics } from '../transfer-logistics/logistics-authorization.js';
import { damagePermissions } from '../damage-waste/damage-rules.js';
import { tracePermissions } from '../traceability/traceability-policy.js';

const access = {
  projects: [project.read, project.create],
  'location-map': [project.sitesRead, project.warehousesRead],
  inventory: ['inventory_stock.read'],
  approvals: Object.values(approvalPermissions),
  'material-matching': [
    'material_requests.read',
    'material_requests.create',
    'material_requests.update',
    'material_requests.submit',
    'material_matching.read',
    'material_matching.run',
    'material_matching.confirm',
  ],
  'transfer-logistics': [logistics.read, logistics.receive],
  'damage-waste': [damagePermissions.read],
  traceability: [tracePermissions.read, tracePermissions.scan],
  'material-demand': ['material_requests.read', 'surplus_shortage.create'],
  driver: [logistics.driver],
  assessments: ['surplus_shortage.create'],
  optimization: ['optimization.run','optimization.read'],
  'what-if': ['optimization.run'],
  procurement: ['boq.read','boq.write','boq.approve','procurement.read','procurement.write',
    'procurement.approve','procurement.order','procurement.issue','procurement.receive','documents.read','documents.write'],
  suppliers: ['supplier-intelligence.read'],
  analytics: ['analytics.read'],
  predictive: ['predictive-analytics.read'],
};

export const workspacePermissions = [...new Set(Object.values(access).flat().concat(['approval.request.read','inventory_stock.create','stock_movement.create']))];

// Effective grants can be company, project or site scoped. Domain APIs still check the record scope.
export function visibleWorkspaces(grants: readonly { code: string }[]) {
  const granted = new Set(grants.map((grant) => grant.code));
  return Object.entries(access).flatMap(([workspace, codes]) =>
    codes.some((code) => granted.has(code)) ? [workspace] : [],
  );
}
