// Model the active-membership query and selected scope relations used by grants().
export function membershipFixture(lookup: (args: any) => Promise<any>) {
  return {
    findMany: async (args: any) => {
      const { companyId, userId } = args.where;
      const member = await lookup({
        ...args,
        where: { ...args.where, companyId_userId: { companyId, userId } },
      });
      if (
        !member ||
        member.status !== 'ACTIVE' ||
        member.company.status !== 'ACTIVE'
      )
        return [];
      return [
        {
          companyId,
          roleAssignments: member.roleAssignments
            .filter(
              (a: any) =>
                a.isActive !== false &&
                a.role.isActive &&
                (!a.expiresAt || a.expiresAt > new Date()),
            )
            .map((a: any) => ({
              ...a,
              projectId:
                a.scopeType === 'COMPANY' ? null : (a.projectId ?? null),
              siteId: a.siteId ?? null,
              project: a.projectId ? { companyId } : null,
              role: {
                ...a.role,
                rolePermissions: a.role.rolePermissions.filter(
                  (r: any) => r.permission.isActive,
                ),
              },
            })),
        },
      ];
    },
  };
}
