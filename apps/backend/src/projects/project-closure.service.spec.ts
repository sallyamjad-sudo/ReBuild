import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '../generated/prisma/client.js';
import { ProjectClosureService } from './project-closure.service.js';

const closure = new ProjectClosureService();
function fixture() {
  const delegate = () => ({ count: vi.fn().mockResolvedValue(0) });
  return {
    $queryRaw: vi.fn().mockResolvedValue([{ count: 0 }]),
    inventoryInspection: delegate(),
    materialRequest: delegate(),
    reservation: delegate(),
    projectAllocation: delegate(),
    transfer: delegate(),
    inventoryStock: delegate(),
    damageReport: delegate(),
    materialRecovery: delegate(),
    wasteRecord: delegate(),
    materialDemand: delegate(),
    purchaseRequest: delegate(),
    purchaseOrder: delegate(),
  };
}

describe('ProjectClosureService', () => {
  it('counts separately owned physical stock, allocations and both sides of obligations', async () => {
    const db = fixture();
    db.reservation.count.mockResolvedValue(2);
    db.inventoryStock.count.mockResolvedValueOnce(3);
    db.transfer.count
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(4);
    const project = { id: 'project', companyId: 'company' };
    const result = await closure.evaluate(
      db as unknown as Prisma.TransactionClient,
      project,
    );
    expect(result.ready).toBe(false);
    expect(result.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'reservations',
          count: 2,
          status: 'BLOCKED',
        }),
        expect.objectContaining({
          id: 'usableStock',
          count: 3,
          status: 'BLOCKED',
        }),
        expect.objectContaining({ id: 'inTransit', count: 1 }),
        expect.objectContaining({ id: 'partialTransfers', count: 4 }),
      ]),
    );
    expect(db.inventoryStock.count.mock.calls[0][0].where.location).toEqual({
      companyId: 'company',
      OR: [
        { warehouseId: null, site: { projectId: 'project' } },
        {
          siteId: null,
          warehouse: {
            projectId: 'project',
            companyId: 'company',
            warehouseType: 'PROJECT',
          },
        },
      ],
    });
    expect(db.reservation.count.mock.calls[0][0].where.OR).toEqual(
      expect.arrayContaining([
        { requestItem: { request: { projectId: 'project' } } },
        { projectAllocation: { projectId: 'project' } },
      ]),
    );
  });

  it('blocks independently on every persisted obligation category', async () => {
    const db = fixture();
    for (const delegate of [
      db.materialRequest,
      db.reservation,
      db.projectAllocation,
      db.transfer,
      db.inventoryStock,
      db.damageReport,
      db.materialRecovery,
      db.wasteRecord,
      db.materialDemand,
      db.purchaseRequest,
      db.purchaseOrder,
      db.inventoryInspection,
    ])
      delegate.count.mockResolvedValue(1);
    db.$queryRaw.mockResolvedValue([{ count: 1 }]);
    const result = await closure.evaluate(
      db as unknown as Prisma.TransactionClient,
      { id: 'p', companyId: 'c' },
    );
    expect(result.ready).toBe(false);
    expect(
      result.checks
        .filter(({ status }) => status === 'BLOCKED')
        .map(({ id }) => id)
        .sort(),
    ).toEqual([
      'allocations',
      'approvals',
      'damageReports',
      'damagedStock',
      'demands',
      'inTransit',
      'inspections',
      'inventoryIntegrity',
      'partialTransfers',
      'pendingTransfers',
      'purchaseOrders',
      'purchaseRequests',
      'quarantinedStock',
      'recoveries',
      'requests',
      'reservations',
      'usableStock',
      'waste',
    ]);
  });

  it('keeps untracked obligations visible without claiming a zero count', async () => {
    const result = await closure.evaluate(
      fixture() as unknown as Prisma.TransactionClient,
      { id: 'p', companyId: 'c' },
    );
    expect(result.ready).toBe(true);
    expect(result.checks).toContainEqual(
      expect.objectContaining({ status: 'WARNING', count: null }),
    );
  });

  it.each([{ siteId: 'site' }, { warehouseId: 'warehouse' }])(
    'denies deactivation with a live reservation at %o',
    async (scope) => {
      const db = fixture();
      db.reservation.count.mockResolvedValue(1);
      await expect(
        closure.assertLocationCanDeactivate(
          db as unknown as Prisma.TransactionClient,
          scope,
        ),
      ).rejects.toThrow('before deactivation');
    },
  );
});
