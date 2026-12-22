import { it, expect, vi } from 'vitest';
import type { Prisma } from '../generated/prisma/client.js';
import { auditProject } from './project-audit.js';

it('keeps the entity projectId distinct from timeline context and strips secrets', async () => {
  const create = vi.fn();
  const db = { auditLog: { create } } as unknown as Prisma.TransactionClient;
  await auditProject(db, {
    companyId: 'company',
    projectId: 'context',
    actorUserId: 'actor',
    entityType: 'RoleAssignment',
    entityId: 'assignment',
    action: 'PROJECT_ROLE_REVOKED',
    before: {
      projectId: null,
      siteId: 'site',
      isActive: true,
      passwordHash: 'secret',
    },
    after: {
      projectId: null,
      siteId: 'site',
      isActive: false,
      accessToken: 'secret',
    },
  });
  expect(create.mock.calls[0][0].data).toMatchObject({
    previousValues: {
      projectId: null,
      contextProjectId: 'context',
      siteId: 'site',
      isActive: true,
    },
    newValues: {
      projectId: null,
      contextProjectId: 'context',
      siteId: 'site',
      isActive: false,
    },
  });
  expect(JSON.stringify(create.mock.calls[0])).not.toContain('secret');
});
