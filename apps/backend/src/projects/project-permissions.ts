export const permissions = {
  read: 'projects.read',
  create: 'projects.create',
  update: 'projects.update',
  transition: 'projects.transition',
  archive: 'projects.archive',
  activity: 'projects.activity.read',
  closure: 'projects.closure.read',
  sitesRead: 'projects.sites.read',
  sitesManage: 'projects.sites.manage',
  warehousesRead: 'projects.warehouses.read',
  warehousesManage: 'projects.warehouses.manage',
  teamRead: 'projects.team.read',
  teamManage: 'projects.team.manage',
} as const;

export const activityActions = [
  'PROJECT_CREATED',
  'PROJECT_UPDATED',
  'PROJECT_TRANSITIONED',
  'PROJECT_ARCHIVED',
  'SITE_CREATED',
  'SITE_UPDATED',
  'WAREHOUSE_CREATED',
  'WAREHOUSE_UPDATED',
  'PROJECT_ROLE_ASSIGNED',
  'PROJECT_ROLE_REVOKED',
  'MATERIAL_REQUEST_CANCELLED',
] as const;
