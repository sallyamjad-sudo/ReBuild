
import { describe, expect, it, vi } from 'vitest';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { AuthorizationService } from '../auth/authorization.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

describe('Surplus Shortage Permissions', () => {
  function setup(
    userId?: string,
    companyId?: string,
    membership: unknown = null,
  ) {
    const findMany = vi.fn().mockResolvedValue(
      membership ? [{ companyId: companyId ?? '', roleAssignments: membership.roleAssignments }] : [],
    );

    const prisma = {
      companyMember: { findMany },
    } as unknown as PrismaService;

    const reflector = {
      getAllAndOverride: vi.fn().mockReturnValue([
        'surplus_shortage.create',
      ]),
    } as unknown as Reflector;

    const authorization = new AuthorizationService(prisma);
    const guard = new PermissionsGuard(reflector, authorization);

    const request = {
      user: userId ? { id: userId, email: 'test@example.com' } : undefined,
      authorizationScope: companyId ? { companyId } : undefined,
    };

    const context = {
      getHandler: () => function handler() {},
      getClass: () => class Controller {},
      switchToHttp: () => ({
        getRequest: () => request,
      }),
    } as unknown as ExecutionContext;

    return { guard, context, findMany };
  }

  it('rejects unauthenticated users', async () => {
    const { guard, context } = setup(undefined, 'company-1');

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects requests without verified company scope', async () => {
    const { guard, context } = setup('user-1');

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('rejects users without active company membership', async () => {
    const { guard, context, findMany } = setup(
      'user-1',
      'company-1',
    );

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    expect(findMany).toHaveBeenCalledOnce();
  });

  it('rejects users without the required permission', async () => {
    const membership = {
      status: 'ACTIVE',
      company: { status: 'ACTIVE' },
      roleAssignments: [],
    };

    const { guard, context } = setup(
      'user-1',
      'company-1',
      membership,
    );

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('allows a user with the required company-level permission', async () => {
    const membership = {
      status: 'ACTIVE',
      company: { status: 'ACTIVE' },
      roleAssignments: [
        {
          isActive: true,
          expiresAt: null,
          scopeType: 'COMPANY',
          projectId: null,
          siteId: null,
          role: {
            isActive: true,
            companyId: 'company-1',
            rolePermissions: [
              {
                permission: {
                  code: 'surplus_shortage.create',
                  isActive: true,
                },
              },
            ],
          },
        },
      ],
    };

    const { guard, context } = setup(
      'user-1',
      'company-1',
      membership,
    );

    await expect(guard.canActivate(context)).resolves.toBe(true);
  });
});
