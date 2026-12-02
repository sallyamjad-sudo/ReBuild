import type { Prisma } from '../generated/prisma/client.js';

export function withinProject(
  projectId: string,
): Prisma.RoleAssignmentWhereInput {
  return {
    OR: [
      { scopeType: 'PROJECT', projectId, siteId: null },
      { scopeType: 'SITE', projectId: null, site: { projectId } },
    ],
  };
}

export function activeTeamWhere(
  companyId: string,
  projectId: string,
): Prisma.RoleAssignmentWhereInput {
  return {
    ...withinProject(projectId),
    isActive: true,
    AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }],
    role: { companyId, isActive: true },
    companyMember: { companyId, status: 'ACTIVE', user: { status: 'ACTIVE' } },
  };
}
