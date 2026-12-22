import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthorizationService } from './authorization.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';

const code = 'projects.read';
const userId = 'user-1';
const companyId = 'company-1';
const projectId = 'project-1';
const siteId = 'site-1';
const permission = { permission: { code } };
const base = {
  scopeType: 'PROJECT',
  projectId,
  siteId: null,
  project: { companyId },
  site: null,
  expiresAt: null,
  role: { companyId, rolePermissions: [permission] },
};

describe('AuthorizationService', () => {
  const findMany = vi.fn();
  const auth = new AuthorizationService({
    companyMember: { findMany },
  } as unknown as PrismaService);
  const scope = { companyId, projectId };
  const assert = (target = scope) =>
    auth.assertPermission(userId, code, target);
  const assignments = (...roleAssignments: object[]) =>
    findMany.mockResolvedValue([{ companyId, roleAssignments }]);

  beforeEach(() => {
    findMany.mockReset();
    assignments(base);
  });

  it('filters user, membership, company, role, assignment, expiry, and permission state in the database', async () => {
    await expect(assert()).resolves.toBeUndefined();
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId,
          companyId,
          status: 'ACTIVE',
          company: { status: 'ACTIVE' },
          user: { status: 'ACTIVE' },
        },
        select: expect.objectContaining({
          roleAssignments: expect.objectContaining({
            where: {
              isActive: true,
              OR: [
                { expiresAt: null },
                { expiresAt: { gt: expect.any(Date) } },
              ],
              role: {
                isActive: true,
                rolePermissions: {
                  some: {
                    permission: { isActive: true, code: { in: [code] } },
                  },
                },
              },
            },
          }),
        }),
      }),
    );
  });

  it('denies access without authentication or a verified company scope', async () => {
    await expect(auth.assertPermission('', code, scope)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(
      auth.assertPermission(userId, code, { companyId: '' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(findMany).not.toHaveBeenCalled();
  });

  it.each(['inactive user', 'inactive membership', 'inactive company'])(
    'denies %s excluded by the membership query',
    async () => {
      findMany.mockResolvedValue([]);
      await expect(assert()).rejects.toBeInstanceOf(ForbiddenException);
    },
  );

  it.each([
    'expired assignment',
    'disabled role',
    'disabled permission',
    'missing permission',
  ])('denies %s excluded by the grant query', async () => {
    assignments();
    await expect(assert()).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('allows well-formed company scope across that company', async () => {
    assignments({
      ...base,
      scopeType: 'COMPANY',
      projectId: null,
      project: null,
    });
    await expect(
      assert({ companyId, projectId: 'different' }),
    ).resolves.toBeUndefined();
    await expect(
      assert({ companyId: 'different', projectId }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('denies another project and company-only actions from project scope', async () => {
    await expect(
      assert({ companyId, projectId: 'different' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      auth.assertPermission(userId, code, { companyId }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('allows a site grant only on the verified site in its own project', async () => {
    assignments({
      ...base,
      scopeType: 'SITE',
      projectId: null,
      project: null,
      siteId,
      site: { projectId, project: { companyId } },
    });
    await expect(
      auth.assertPermission(userId, code, { ...scope, siteId }),
    ).resolves.toBeUndefined();
    await expect(
      auth.assertPermission(userId, code, { ...scope, siteId: 'different' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(assert()).rejects.toBeInstanceOf(ForbiddenException);
  });

  it.each([
    { scopeType: 'COMPANY' },
    { siteId },
    { project: { companyId: 'foreign' } },
    { role: { ...base.role, companyId: 'foreign' } },
    {
      scopeType: 'SITE',
      projectId: null,
      siteId,
      site: { projectId, project: { companyId: 'foreign' } },
    },
  ])('rejects malformed or inconsistent grants (%o)', async (override) => {
    assignments({ ...base, ...override });
    await expect(assert()).rejects.toBeInstanceOf(ForbiddenException);
  });
});
