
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

@Injectable()
export class AuthorizationService {
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  async assertPermission(
    userId: string,
    permissionCode: string,
    scope: PermissionScope,
    db: Pick<Prisma.TransactionClient, 'companyMember'> = this.prisma,
  ): Promise<void> {
    if (!userId) {
      throw new UnauthorizedException(
        'Authentication required',
      );
    }

    if (!scope.companyId) {
      throw new ForbiddenException(
        'Verified company scope required',
      );
    }

    const membership =
      await db.companyMember.findUnique({
        where: {
          companyId_userId: {
            companyId: scope.companyId,
            userId,
          },
        },
        include: {
          company: true,
          roleAssignments: {
            where: {
              isActive: true,
            },
            include: {
              role: {
                include: {
                  rolePermissions: {
                    include: {
                      permission: true,
                    },
                  },
                },
              },
            },
          },
        },
      });

    if (
      !membership ||
      membership.status !== 'ACTIVE' ||
      membership.company.status !== 'ACTIVE'
    ) {
      throw new ForbiddenException(
        'No active company membership',
      );
    }

    const now = new Date();

    for (const assignment of membership.roleAssignments) {
      if (
        assignment.expiresAt &&
        assignment.expiresAt <= now
      ) {
        continue;
      }

      if (
        !assignment.role.isActive ||
        assignment.role.companyId !== scope.companyId
      ) {
        continue;
      }

      const scopeMatches =
        assignment.scopeType === 'COMPANY' ||
        (
          assignment.scopeType === 'PROJECT' &&
          !!scope.projectId &&
          assignment.projectId === scope.projectId
        ) ||
        (
          assignment.scopeType === 'SITE' &&
          !!scope.siteId &&
          assignment.siteId === scope.siteId
        );

      if (!scopeMatches) {
        continue;
      }

      const allowed =
        assignment.role.rolePermissions.some(
          (rolePermission) =>
            rolePermission.permission.isActive &&
            rolePermission.permission.code ===
              permissionCode,
        );

      if (allowed) {
        return;
      }
    }

    throw new ForbiddenException(
      'Insufficient permissions',
    );
  }
}
