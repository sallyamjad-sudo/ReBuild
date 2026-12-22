import { describe, it, expect, vi } from 'vitest';
import { Prisma } from '../generated/prisma/client.js';
import { receivePurchase } from './purchase-receipt.js';
import { purchasedCoverage, uncommitted } from './commitment-balance.js';

const d = (x: number) => new Prisma.Decimal(x);
const scope = { companyId: 'c', projectId: 'p' };
function fixture() {
  const input = {
    requestKey: 'receipt',
    batchId: 'batch',
    locationId: 'location',
    usable: '3',
    damaged: '1',
    quarantined: '1',
  };
  const demand = {
    ...scope,
    id: 'd',
    siteId: 'site',
    materialId: 'm',
    status: 'OPEN',
    requiredQuantity: d(10),
    fulfilledQuantity: d(0),
  };
  const line = {
    id: 'line',
    materialId: 'm',
    material: { baseUnit: 'kg' },
    unit: 'kg',
    receivedQuantity: d(0),
    orderedQuantity: d(10),
    purchaseRequestItem: {
      materialId: 'm',
      unit: 'kg',
      purchaseRequest: { ...scope, status: 'ORDERED' },
      demand,
    },
  };
  const order = {
    issuedAt: new Date(),
    supplierId: 's',
    status: 'ISSUED',
    purchaseOrderItems: [line],
  };
  const location = {
    id: 'location',
    isActive: true,
    companyId: 'c',
    siteId: 'site',
    warehouseId: null,
    site: { status: 'ACTIVE', projectId: 'p', project: { companyId: 'c' } },
    warehouse: null,
  };
  const tx = {
    purchaseOrder: { findFirst: vi.fn(async () => order), update: vi.fn() },
    inventoryLocation: { findFirst: vi.fn(async () => location) },
    project: { findMany: vi.fn(async () => [{ id: 'p', status: 'ACTIVE' }]) },
    materialBatch: { findFirst: vi.fn().mockResolvedValue({ id: 'batch' }) },
    purchaseReceiptLine: {
      findUnique: vi.fn(),
      create: vi.fn(async ({ data }) => data),
    },
    purchaseOrderItem: { update: vi.fn() },
    materialDemand: { update: vi.fn() },
    auditLog: { create: vi.fn() },
  };
  const movements = { postPurchaseReceipt: vi.fn() };
  const notices = { recipients: vi.fn(async () => ['user']), enqueue: vi.fn() };
  const auth = { assertPermissions: vi.fn(), assertPermission: vi.fn() };
  const run = () =>
    receivePurchase(
      tx as never,
      auth as never,
      notices as never,
      movements as never,
      scope,
      'actor',
      'order',
      input,
    );
  return { run, tx, order, line, location, input, movements, notices, auth };
}
describe('Purchase receipt orchestration', () => {
  it('posts physical quantities by condition and fulfills usable stock only', async () => {
    const { run, tx, movements, notices } = fixture();
    const receipt = await run();
    expect(receipt.receivedQuantity.toString()).toBe('5');
    expect(movements.postPurchaseReceipt).toHaveBeenCalledWith(
      tx,
      'actor',
      'receipt',
      'batch',
      'location',
      { usable: d(3), damaged: d(1), quarantined: d(1) },
    );
    expect(tx.materialDemand.update).toHaveBeenCalledWith({
      where: { id: 'd' },
      data: { status: 'PARTIALLY_FULFILLED', fulfilledQuantity: d(3) },
    });
    expect(tx.purchaseOrder.update).toHaveBeenCalledWith({
      where: { id: 'order' },
      data: { status: 'PARTIALLY_RECEIVED' },
    });
    expect(notices.enqueue).toHaveBeenCalledOnce();
  });
  it('completes a physical order and never posts a retry twice', async () => {
    const { run, tx, line, order, input, movements } = fixture();
    line.receivedQuantity = d(5);
    const previous = await run();
    expect(tx.purchaseOrder.update).toHaveBeenCalledWith({
      where: { id: 'order' },
      data: { status: 'RECEIVED' },
    });
    order.status = 'RECEIVED';
    tx.purchaseReceiptLine.findUnique.mockResolvedValue(previous);
    expect(await run()).toBe(previous);
    input.damaged = '2';
    await expect(run()).rejects.toMatchObject({ status: 409 });
    expect(movements.postPurchaseReceipt).toHaveBeenCalledOnce();
  });
  it.each(['excess', 'site', 'project', 'batch', 'company', 'permission'])(
    'rejects %s before posting',
    async (kind) => {
      const { run, tx, line, location, movements, auth } = fixture();
      if (kind === 'excess') line.receivedQuantity = d(6);
      if (kind === 'site') location.siteId = 'other';
      if (kind === 'project') location.site.projectId = 'other';
      if (kind === 'batch') tx.materialBatch.findFirst.mockResolvedValue(null);
      if (kind === 'company') location.site.project.companyId = 'other';
      if (kind === 'permission')
        auth.assertPermissions.mockRejectedValue(new Error('denied'));
      await expect(run()).rejects.toThrow();
      expect(tx.purchaseReceiptLine.create).not.toHaveBeenCalled();
      expect(movements.postPurchaseReceipt).not.toHaveBeenCalled();
    },
  );
  it.each(['REJECTED','CANCELLED','PENDING_APPROVAL','DRAFT'])('never receives a %s request',async status=>{
    const {run,line,tx,movements}=fixture();
    line.purchaseRequestItem.purchaseRequest.status=status;
    await expect(run()).rejects.toMatchObject({status:409});
    expect(tx.purchaseReceiptLine.create).not.toHaveBeenCalled();
    expect(movements.postPurchaseReceipt).not.toHaveBeenCalled();
  });

  it('rejects a changed material unit and does not accept multi-line orders',async()=>{
    const {run,line,order,tx}=fixture();
    line.material.baseUnit='ton';
    await expect(run()).rejects.toMatchObject({status:409});
    line.material.baseUnit='kg';
    order.purchaseOrderItems.push({...line,id:'second'});
    await expect(run()).rejects.toMatchObject({status:409});
    expect(tx.purchaseReceiptLine.create).not.toHaveBeenCalled();
  });

  it('records a fully quarantined delivery without fulfilling material demand',async()=>{
    const {run,input,tx}=fixture();
    Object.assign(input,{usable:'0',damaged:'0',quarantined:'10'});
    await run();
    expect(tx.materialDemand.update).not.toHaveBeenCalled();
    expect(tx.purchaseOrder.update).toHaveBeenCalledWith({where:{id:'order'},data:{status:'RECEIVED'}});
  });

  it('deducts prior orders from supplier capacity without duplicating received units', () => {
    expect(
      uncommitted({
        remainingQuantity: d(10),
        procurementLines: [{ orderedQuantity: d(7) }],
      }).toString(),
    ).toBe('3');
    expect(
      purchasedCoverage({
        request: scope,
        materialId: 'm',
        materialDemands: [
          {
            ...scope,
            materialId: 'm',
            fulfilledQuantity: d(3),
            purchaseRequestItems: [
              {
                requestedQuantity: d(8),
                purchaseOrderItems: [{ receivedQuantity: d(5) }],
              },
            ],
          },
        ],
      }).toString(),
    ).toBe('6');
  });
});
