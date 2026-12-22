import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthorizationService } from '../auth/authorization.service.js';
import { AuthorizationScopeService } from '../auth/scopes/authorization-scope.service.js';
import type { Prisma, ProjectStatus } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { ProjectClosureService } from './project-closure.service.js';
import { ProjectsService } from './projects.service.js';

const companyId = 'd6d7eaf1-a00d-4d13-bccf-af4e325b58ac';
const projectId = '63a61e46-14f2-471f-8c48-e40a25833f20';
const actor = '55f8170d-48f2-4fa8-bd26-e616cf6aec5d';
const tx = {
  project: {
    create: vi.fn(),
    count: vi.fn(),
    findMany: vi.fn(),
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  site: { count: vi.fn() },
  auditLog: { create: vi.fn() },
};
const transaction = vi.fn();
const prisma = { $transaction: transaction } as unknown as PrismaService;
const auth = { grants: vi.fn(), assertPermission: vi.fn() };
const closure = { evaluate: vi.fn() };
const service = new ProjectsService(
  prisma,
  auth as unknown as AuthorizationService,
  new AuthorizationScopeService(prisma),
  closure as unknown as ProjectClosureService,
);
const values = {
  companyId,
  code: 'BLD-1',
  name: 'West wing',
  endDate: '2030-02-28',
};
const current = (status: ProjectStatus) => ({
  ...values,
  id: projectId,
  startDate: new Date('2030-01-01'),
  endDate: new Date('2030-02-28'),
  status,
});

describe('ProjectsService', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    transaction.mockImplementation(
      async (callback: (db: Prisma.TransactionClient) => unknown) =>
        callback(tx as unknown as Prisma.TransactionClient),
    );
    tx.project.findUnique.mockResolvedValue(current('PLANNING'));
    tx.project.create.mockResolvedValue(current('PLANNING'));
    tx.project.findMany.mockResolvedValue([]);
    tx.project.count.mockResolvedValue(0);
    tx.site.count.mockResolvedValue(1);
    closure.evaluate.mockResolvedValue({ ready: true });
  });

  it('creates in PLANNING and audits the authenticated actor in the same transaction', async () => {
    await service.create(actor, values);
    expect(auth.assertPermission).toHaveBeenCalledWith(
      actor,
      'projects.create',
      { companyId },
      tx,
    );
    expect(tx.project.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        ...values,
        status: 'PLANNING',
        endDate: new Date(values.endDate),
      }),
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        companyId,
        actorUserId: actor,
        entityId: projectId,
        action: 'PROJECT_CREATED',
      }),
    });
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'Serializable',
      timeout: 15000,
    });
  });

  it.each([
    { companyId: 'invalid' },
    { startDate: '2030-02-31' },
    { startDate: '2030-03-01' },
    { name: ' ' },
    { status: 'ACTIVE' },
    { code: 'a'.repeat(51) },
  ])('rejects invalid creation fields (%o)', async (invalid) => {
    await expect(
      service.create(actor, { ...values, ...invalid }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.project.create).not.toHaveBeenCalled();
  });

  it('maps a duplicate project code to a company-scoped conflict', async () => {
    tx.project.create.mockRejectedValueOnce({ code: 'P2002' });
    await expect(service.create(actor, values)).rejects.toThrow(
      'Project code already exists in this company',
    );
  });

  it('denies unauthorized creation before any write', async () => {
    auth.assertPermission.mockRejectedValueOnce(new ForbiddenException());
    await expect(service.create(actor, values)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(tx.project.create).not.toHaveBeenCalled();
  });

  it('applies the identical allowed scope to the filtered page and total', async () => {
    auth.grants.mockResolvedValue([
      { companyId, projectId },
      { companyId, projectId: 'site-project', siteId: 'site' },
      { companyId: 'other-company' },
    ]);
    await expect(
      service.findAll(actor, { q: 'wing', page: '2', pageSize: '5' }),
    ).resolves.toEqual({ items: [], page: 2, pageSize: 5, total: 0 });
    const where = tx.project.findMany.mock.calls[0][0].where;
    expect(where.AND[0].OR).toEqual([
      { companyId, id: projectId },
      { companyId: 'other-company', id: undefined },
    ]);
    expect(tx.project.count).toHaveBeenCalledWith({ where });
    expect(tx.project.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 5, take: 5 }),
    );
  });

  it('does not query portfolio rows or totals without a project-level grant', async () => {
    auth.grants.mockResolvedValue([{ companyId, projectId, siteId: 'site' }]);
    await expect(service.findAll(actor, {})).resolves.toEqual({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
    });
    expect(tx.project.findMany).not.toHaveBeenCalled();
    expect(tx.project.count).not.toHaveBeenCalled();
  });

  it.each([{ status: 'ACTIVE' }, { companyId }, { endDate: '2029-12-31' }])(
    'rejects unsafe editing (%o)',
    async (invalid) => {
      await expect(
        service.update(actor, projectId, invalid),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(tx.project.update).not.toHaveBeenCalled();
    },
  );

  it('rejects activation without an active site and unknown transitions', async () => {
    tx.site.count.mockResolvedValueOnce(0);
    await expect(
      service.transition(actor, projectId, { status: 'ACTIVE' }),
    ).rejects.toThrow('at least one site');
    await expect(
      service.transition(actor, projectId, {
        status: 'COMPLETED',
        externalObligationsAcknowledged: true,
      }),
    ).rejects.toThrow('Cannot move');
    expect(tx.project.update).not.toHaveBeenCalled();
  });

  it('rejects unauthorized transitions', async () => {
    auth.assertPermission.mockRejectedValueOnce(new ForbiddenException());
    await expect(
      service.transition(actor, projectId, { status: 'ACTIVE' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.project.update).not.toHaveBeenCalled();
  });

  it.each(['COMPLETED', 'CANCELLED'] as const)(
    'blocks %s when transactional closure finds obligations',
    async (status) => {
      const before = current('ACTIVE');
      tx.project.findUnique.mockResolvedValue(before);
      closure.evaluate.mockResolvedValue({ ready: false });
      await expect(
        service.transition(actor, projectId, {
          status,
          reason: 'Contract ended early',
          externalObligationsAcknowledged: true,
        }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(closure.evaluate).toHaveBeenCalledWith(tx, before);
      expect(tx.auditLog.create).not.toHaveBeenCalled();
    },
  );

  it('protects archival with its own permission and makes archived projects read-only', async () => {
    await expect(
      service.transition(actor, projectId, {}, true),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(auth.assertPermission).toHaveBeenCalledWith(
      actor,
      'projects.archive',
      { companyId, projectId },
      tx,
    );
    tx.project.findUnique.mockResolvedValue(current('ARCHIVED'));
    await expect(
      service.update(actor, projectId, { name: 'Renamed' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rechecks status after a serialization conflict and rejects the stale transition', async () => {
    tx.project.findUnique
      .mockResolvedValueOnce(current('ACTIVE'))
      .mockResolvedValueOnce(current('ON_HOLD'));
    tx.project.update.mockRejectedValueOnce({ code: 'P2034' });
    await expect(
      service.transition(actor, projectId, {
        status: 'COMPLETED',
        externalObligationsAcknowledged: true,
      }),
    ).rejects.toThrow('Cannot move from ON_HOLD');
    expect(transaction).toHaveBeenCalledTimes(2);
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('propagates audit failure from within the write transaction', async () => {
    tx.auditLog.create.mockRejectedValueOnce(new Error('write failed'));
    await expect(service.create(actor, values)).rejects.toThrow('write failed');
    expect(transaction).toHaveBeenCalledTimes(1);
  });
});
