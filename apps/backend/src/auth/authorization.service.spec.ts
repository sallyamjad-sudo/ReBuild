
import {
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthorizationService } from './authorization.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

describe('AuthorizationService', () => {
  let service: AuthorizationService;

  const userId = 'user-1';
  const companyId = 'company-1';
  const projectId = 'project-1';
  const siteId = 'site-1';
  const permissionCode = 'inventory_stock.read';

  const prisma = {
    companyMember: {
      findUnique: vi.fn(),
    },
  };

  const makeAssignment = (
    overrides: Record<string, any> = {},
  ) => ({
    isActive: true,
    expiresAt: null,
    scopeType: 'PROJECT',
    projectId,
    siteId: null,
    role: {
      isActive: true,
      companyId,
      rolePermissions: [
        {
          permission: {
            code: permissionCode,
            isActive: true,
          },
        },
      ],
    },
    ...overrides,
  });

  const makeMembership = (
    assignments = [makeAssignment()],
  ) => ({
    userId,
    companyId,
    status: 'ACTIVE',
    company: {
      id: companyId,
      status: 'ACTIVE',
    },
    roleAssignments: assignments,
  });

  beforeEach(async () => {
    vi.resetAllMocks();

    const module: TestingModule =
      await Test.createTestingModule({
        providers: [
          AuthorizationService,
          {
            provide: PrismaService,
            useValue: prisma,
          },
        ],
      }).compile();

    service = module.get<AuthorizationService>(
      AuthorizationService,
    );

    prisma.companyMember.findUnique.mockResolvedValue(
      makeMembership(),
    );
  });

  it('allows access with a matching PROJECT permission', async () => {
    await expect(
      service.assertPermission(
        userId,
        permissionCode,
        { companyId, projectId },
      ),
    ).resolves.toBeUndefined();

    expect(
      prisma.companyMember.findUnique,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          companyId_userId: {
            companyId,
            userId,
          },
        },
      }),
    );
  });

  it('denies access without an authenticated user', async () => {
    await expect(
      service.assertPermission(
        '',
        permissionCode,
        { companyId, projectId },
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(
      prisma.companyMember.findUnique,
    ).not.toHaveBeenCalled();
  });

  it('denies access without a verified company scope', async () => {
    await expect(
      service.assertPermission(
        userId,
        permissionCode,
        { companyId: '' },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(
      prisma.companyMember.findUnique,
    ).not.toHaveBeenCalled();
  });

  it('denies access when company membership does not exist', async () => {
    prisma.companyMember.findUnique.mockResolvedValue(null);

    await expect(
      service.assertPermission(
        userId,
        permissionCode,
        { companyId, projectId },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('denies inactive company membership', async () => {
    prisma.companyMember.findUnique.mockResolvedValue({
      ...makeMembership(),
      status: 'INACTIVE',
    });

    await expect(
      service.assertPermission(
        userId,
        permissionCode,
        { companyId, projectId },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('denies access when the company is inactive', async () => {
    prisma.companyMember.findUnique.mockResolvedValue({
      ...makeMembership(),
      company: {
        id: companyId,
        status: 'INACTIVE',
      },
    });

    await expect(
      service.assertPermission(
        userId,
        permissionCode,
        { companyId, projectId },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('allows COMPANY scope across projects in the same company', async () => {
    prisma.companyMember.findUnique.mockResolvedValue(
      makeMembership([
        makeAssignment({
          scopeType: 'COMPANY',
          projectId: null,
          siteId: null,
        }),
      ]),
    );

    await expect(
      service.assertPermission(
        userId,
        permissionCode,
        {
          companyId,
          projectId: 'another-project',
        },
      ),
    ).resolves.toBeUndefined();
  });

  it('denies PROJECT scope for another project', async () => {
    await expect(
      service.assertPermission(
        userId,
        permissionCode,
        {
          companyId,
          projectId: 'another-project',
        },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('allows matching SITE scope', async () => {
    prisma.companyMember.findUnique.mockResolvedValue(
      makeMembership([
        makeAssignment({
          scopeType: 'SITE',
          projectId: null,
          siteId,
        }),
      ]),
    );

    await expect(
      service.assertPermission(
        userId,
        permissionCode,
        {
          companyId,
          siteId,
        },
      ),
    ).resolves.toBeUndefined();
  });

  it('denies SITE scope for another site', async () => {
    prisma.companyMember.findUnique.mockResolvedValue(
      makeMembership([
        makeAssignment({
          scopeType: 'SITE',
          projectId: null,
          siteId,
        }),
      ]),
    );

    await expect(
      service.assertPermission(
        userId,
        permissionCode,
        {
          companyId,
          siteId: 'another-site',
        },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('denies expired role assignments', async () => {
    prisma.companyMember.findUnique.mockResolvedValue(
      makeMembership([
        makeAssignment({
          expiresAt: new Date('2020-01-01'),
        }),
      ]),
    );

    await expect(
      service.assertPermission(
        userId,
        permissionCode,
        { companyId, projectId },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('denies inactive roles', async () => {
    prisma.companyMember.findUnique.mockResolvedValue(
      makeMembership([
        makeAssignment({
          role: {
            isActive: false,
            companyId,
            rolePermissions: [
              {
                permission: {
                  code: permissionCode,
                  isActive: true,
                },
              },
            ],
          },
        }),
      ]),
    );

    await expect(
      service.assertPermission(
        userId,
        permissionCode,
        { companyId, projectId },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('denies roles belonging to another company', async () => {
    prisma.companyMember.findUnique.mockResolvedValue(
      makeMembership([
        makeAssignment({
          role: {
            isActive: true,
            companyId: 'another-company',
            rolePermissions: [
              {
                permission: {
                  code: permissionCode,
                  isActive: true,
                },
              },
            ],
          },
        }),
      ]),
    );

    await expect(
      service.assertPermission(
        userId,
        permissionCode,
        { companyId, projectId },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('denies inactive permissions', async () => {
    prisma.companyMember.findUnique.mockResolvedValue(
      makeMembership([
        makeAssignment({
          role: {
            isActive: true,
            companyId,
            rolePermissions: [
              {
                permission: {
                  code: permissionCode,
                  isActive: false,
                },
              },
            ],
          },
        }),
      ]),
    );

    await expect(
      service.assertPermission(
        userId,
        permissionCode,
        { companyId, projectId },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('denies missing permission codes', async () => {
    await expect(
      service.assertPermission(
        userId,
        'inventory_stock.create',
        { companyId, projectId },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('denies assignments when no active role is returned', async () => {
    prisma.companyMember.findUnique.mockResolvedValue(
      makeMembership([]),
    );

    await expect(
      service.assertPermission(
        userId,
        permissionCode,
        { companyId, projectId },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
