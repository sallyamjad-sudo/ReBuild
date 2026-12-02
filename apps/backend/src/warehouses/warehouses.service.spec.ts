import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { AuthorizationService } from '../auth/authorization.service.js';
import type { AuthorizationScopeService } from '../auth/scopes/authorization-scope.service.js';
import type { ProjectClosureService } from '../projects/project-closure.service.js';
import { WarehousesService } from './warehouses.service.js';

const id = '325287cb-294f-40bf-913a-b368d9dd7810';
const companyId = '78cf58f2-f138-4d2c-91bf-021d828d682d';
const project = { id, companyId, status: 'ACTIVE' };
function fixture(projectData = project) {
  const transaction = {
    warehouse: { update: vi.fn() },
    siteCount: vi.fn(),
    auditLog: { create: vi.fn() },
  };
  const tx = { ...transaction, site: { count: vi.fn().mockResolvedValue(2) } };
  const db = {
    $transaction: (callback: (db: typeof tx) => unknown) => callback(tx),
  };
  const assertPermission = vi.fn();
  const scopes = {
    resolveProject: vi.fn().mockResolvedValue(projectData),
    resolveSite: vi
      .fn()
      .mockResolvedValue({ id, project: projectData, status: 'ACTIVE' }),
    resolveWarehouse: vi.fn().mockResolvedValue({
      id,
      companyId,
      projectId: id,
      project: projectData,
      isActive: true,
    }),
  };
  const assertLocationCanDeactivate = vi
    .fn()
    .mockRejectedValue(new Error('Unsettled obligations'));
  const service = new WarehousesService(
    db as unknown as PrismaService,
    { assertPermission } as unknown as AuthorizationService,
    scopes as unknown as AuthorizationScopeService,
    { assertLocationCanDeactivate } as unknown as ProjectClosureService,
  );
  return { service, transaction, assertLocationCanDeactivate };
}

describe('WarehousesService', () => {
  it('checks dependencies in the write transaction before deactivation', async () => {
    const { service, transaction, assertLocationCanDeactivate } = fixture();
    await expect(
      service.update('actor', id, { isActive: false }),
    ).rejects.toThrow('Unsettled obligations');
    expect(assertLocationCanDeactivate).toHaveBeenCalledWith(
      expect.any(Object),
      { warehouseId: id },
    );
    expect(transaction.warehouse.update).not.toHaveBeenCalled();
  });

  it('preserves archived project configuration', async () => {
    const { service, transaction } = fixture({
      ...project,
      status: 'ARCHIVED',
    });
    await expect(
      service.update('actor', id, { name: 'Edited' }),
    ).rejects.toThrow('ARCHIVED');
    expect(transaction.warehouse.update).not.toHaveBeenCalled();
  });

  it('rejects project ownership across companies and invalid warehouse shape', async () => {
    const { service } = fixture();
    const body = {
      companyId: id,
      projectId: id,
      name: 'Main',
      warehouseType: 'PROJECT',
    };
    await expect(service.create('actor', body)).rejects.toThrow('same company');
    await expect(
      service.create('actor', { ...body, warehouseType: 'CENTRAL' }),
    ).rejects.toThrow('Only project warehouses');
  });
});
