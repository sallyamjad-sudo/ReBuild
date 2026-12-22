import {
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

export type PermissionScope = {
  companyId: string;
  projectId?: string;
  siteId?: string;
};

type Grant = PermissionScope & { code: string; expiresAt: Date | null };

@Injectable()
export class AuthorizationService {
  constructor(private readonly prisma: PrismaService) {}

  async grants(
    userId: string,
    codes: readonly string[],
    db: Prisma.TransactionClient = this.prisma,
    companyId?: string,
  ): Promise<Grant[]> {
    if (!userId) throw new UnauthorizedException('Authentication required');
    const now = new Date();
    const memberships = await db.companyMember.findMany({
      where: {
        userId,
        companyId,
        status: 'ACTIVE',
        company: { status: 'ACTIVE' },
        user: { status: 'ACTIVE' },
      },
      select: {
        companyId: true,
        roleAssignments: {
          where: {
            isActive: true,
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
            role: {
              isActive: true,
              rolePermissions: {
                some: {
                  permission: { isActive: true, code: { in: [...codes] } },
                },
              },
            },
          },
          select: {
            scopeType: true,
            projectId: true,
            siteId: true,
            expiresAt: true,
            project: { select: { companyId: true } },
            site: {
              select: {
                projectId: true,
                project: { select: { companyId: true } },
              },
            },
            role: {
              select: {
                companyId: true,
                rolePermissions: {
                  where: {
                    permission: { isActive: true, code: { in: [...codes] } },
                  },
                  select: { permission: { select: { code: true } } },
                },
              },
            },
          },
        },
      },
    });
    return memberships.flatMap((membership) =>
      membership.roleAssignments.flatMap((assignment) => {
        const { companyId } = membership;
        if (assignment.role.companyId !== companyId) return [];
        const scoped: PermissionScope = { companyId };
        if (
          assignment.scopeType === 'COMPANY' &&
          assignment.projectId === null &&
          assignment.siteId === null
        ) {
          // Company grants apply to every verified scope in the company.
        } else if (
          assignment.scopeType === 'PROJECT' &&
          assignment.projectId &&
          assignment.siteId === null &&
          assignment.project?.companyId === companyId
        ) {
          scoped.projectId = assignment.projectId;
        } else if (
          assignment.scopeType === 'SITE' &&
          assignment.siteId &&
          assignment.projectId === null &&
          assignment.site?.project.companyId === companyId
        ) {
          scoped.siteId = assignment.siteId;
          scoped.projectId = assignment.site.projectId;
        } else {
          return [];
        }
        return assignment.role.rolePermissions.map(({ permission }) => ({
          ...scoped,
          code: permission.code,
          expiresAt: assignment.expiresAt,
        }));
      }),
    );
  }

  applies(grant: PermissionScope, scope: PermissionScope) {
    return (
      grant.companyId === scope.companyId &&
      (!grant.projectId || grant.projectId === scope.projectId) &&
      (!grant.siteId || grant.siteId === scope.siteId)
    );
  }

  async assertPermission(
    userId: string,
    code: string,
    scope: PermissionScope,
    db?: Prisma.TransactionClient,
  ) {
    await this.assertPermissions(userId, [code], scope, db);
  }

  async assertPermissions(
    userId: string,
    codes: readonly string[],
    scope: PermissionScope,
    db?: Prisma.TransactionClient,
  ) {
    if (!scope.companyId)
      throw new ForbiddenException('Verified company scope required');
    const grants = await this.grants(userId, codes, db, scope.companyId);
    if (
      !codes.every((code) =>
        grants.some(
          (grant) => grant.code === code && this.applies(grant, scope),
        ),
      )
    ) {
      throw new ForbiddenException('Insufficient permissions');
    }
  }
}
