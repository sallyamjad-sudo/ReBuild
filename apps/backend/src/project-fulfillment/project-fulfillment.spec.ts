import { NotificationsService } from '../notifications/notifications.service.js';
import { StockMovementsService } from '../stock-movements/stock-movements.service.js';
import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '../generated/prisma/client.js';
import type { AuthorizationService } from '../auth/authorization.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { BoqService } from './boq.service.js';
import { ProcurementService } from './procurement.service.js';
import {
  ProjectDocumentsService,
  validatePdf,
} from './project-documents.service.js';
import { ProjectWorkflowService } from './project-workflow.service.js';

const d = (value: string | number) => new Prisma.Decimal(value);
const scope = { companyId: 'company', projectId: 'project' };
const item = {
  id: 'item',
  itemCode: 'L01',
  description: 'Synthetic concrete',
  materialId: 'material',
  quantity: d('7.125'),
  unit: 'm3',
  estimatedUnitCost: d('12.25'),
};
const boq = {
  id: 'draft',
  code: 'BQ',
  version: 2,
  status: 'DRAFT',
  title: 'Second revision',
  bOQItems: [item],
};
const input = {
  title: boq.title,
  items: [
    { ...item, quantity: item.quantity.toString(), estimatedUnitCost: '12.25' },
  ],
};
const pdf = {
  originalname: 'estimate.pdf',
  mimetype: 'application/pdf',
  buffer: Buffer.from('%PDF-1.7\nSynthetic QA\n%%EOF\n'),
};

function fixture() {
  const tx = {
    project: {
      findUnique: vi.fn().mockResolvedValue({ companyId: scope.companyId }),
    },
    bOQ: {
      findFirst: vi.fn().mockResolvedValue(boq),
      update: vi.fn().mockResolvedValue({ ...boq, status: 'APPROVED' }),
      create: vi.fn().mockResolvedValue(boq),
      findMany: vi.fn(),
    },
    material: {
      findMany: vi.fn().mockResolvedValue([{ id: 'material', baseUnit: 'm3' }]),
    },
    materialDemand: {
      findFirst: vi.fn().mockResolvedValue({
        ...scope,
        id: 'demand',
        materialId: 'material',
        requiredQuantity: d('7.125'),
        fulfilledQuantity: d('0.125'),
        material: { isActive: true, baseUnit: 'm3' },
        source: 'BOQ',
        boqItem: {
          materialId: 'material',
          unit: 'm3',
          boq: { status: 'APPROVED', projectId: scope.projectId },
        },
      }),
      create: vi.fn(),
      updateMany: vi.fn(),
      update: vi.fn(),
    },
    purchaseReceiptLine: { aggregate: vi.fn().mockResolvedValue({_sum:{receivedQuantity:null}}) },
    reservation: { aggregate: vi.fn().mockResolvedValue({_sum:{quantity:null}}) },
    purchaseRequestItem: {
      findUniqueOrThrow: vi.fn(),
      aggregate: vi
        .fn()
        .mockResolvedValue({ _sum: { requestedQuantity: null } }),
      findFirst: vi.fn().mockResolvedValue({
        id: 'request-line',
        demandId: 'demand',
        materialId: 'material',
        unit: 'm3',
        requestedQuantity: d(7),
      }),
    },
    materialRequestItem: { findFirst: vi.fn() },
    optimizationOptionLine: { findFirst: vi.fn() },
    purchaseRequest: {
      create: vi.fn().mockResolvedValue({ id: 'request', status: 'DRAFT' }),
      findFirst: vi.fn().mockResolvedValue({
        id: 'request',
        status: 'DRAFT',
        purchaseRequestItems: [{ demandId: 'demand' }],
      }),
      update: vi.fn(),
      findMany: vi.fn(),
    },
    purchaseOrderItem: {
      aggregate: vi.fn().mockResolvedValue({ _sum: { orderedQuantity: null } }),
      findFirst: vi.fn(),
    },
    purchaseOrder: {
      create: vi.fn().mockResolvedValue({ id: 'order', status: 'DRAFT' }),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    supplierQuantityCommitment: {
      findFirst: vi.fn().mockResolvedValue({
        id: 'quote',
        confirmedQuantity: d(7),
        remainingQuantity: d(7),
        quotation: {
          unitPrice: d('1.23'),
          currencyCode: 'SAR',
          minimumQuantity: d(1),
          dispatchLocation: { companyId: 'company', supplierId: 'supplier' },
          offer: { supplierId: 'supplier', minimumOrderQuantity: d(1) },
        },
      }),
    },
    documentRecord: {
      create: vi.fn().mockResolvedValue({
        id: 'doc',
        fileSizeBytes: BigInt(pdf.buffer.length),
      }),
      findFirst: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
    },
    auditLog: { create: vi.fn() },
    approvalWorkflow: { findFirst: vi.fn().mockResolvedValue(null), findMany: vi.fn().mockResolvedValue([]) },
    approvalRequest: { findFirst: vi.fn() },
  };
  const transaction = vi.fn((work: (db: typeof tx) => unknown) => work(tx));
  const prisma = {
    ...tx,
    $transaction: transaction,
  } as unknown as PrismaService;
  const assertPermission = vi.fn();
  const auth = { assertPermission } as unknown as AuthorizationService;
  const workflow = new ProjectWorkflowService(prisma, auth);
  return {
    tx,
    transaction,
    assertPermission,
    boqs: new BoqService(prisma, workflow),
    procurement: new ProcurementService(prisma, workflow, auth, new NotificationsService(prisma, auth), new StockMovementsService(prisma, auth)),
    documents: new ProjectDocumentsService(prisma, workflow, auth),
  };
}

describe('project BOQ workflow', () => {
  it('rejects base-unit mismatches and duplicate line codes before writing', async () => {
    const { boqs, tx } = fixture();
    await expect(
      boqs.create('project', 'actor', {
        ...input,
        code: 'BQ',
        items: [{ ...input.items[0], unit: 'kg' }],
      }),
    ).rejects.toThrow('base unit');
    await expect(
      boqs.create('project', 'actor', {
        ...input,
        code: 'BQ',
        items: [input.items[0], input.items[0]],
      }),
    ).rejects.toThrow('unique');
    expect(tx.bOQ.create).not.toHaveBeenCalled();
  });

  it('creates a draft revision without overwriting an approved predecessor', async () => {
    const { boqs, tx } = fixture();
    tx.bOQ.findFirst
      .mockResolvedValueOnce({ ...boq, status: 'APPROVED' })
      .mockResolvedValueOnce(null);
    await boqs.revise('project', 'draft', 'actor', input);
    expect(tx.bOQ.update).not.toHaveBeenCalled();
    expect(tx.bOQ.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          version: 3,
          code: 'BQ',
          status: 'DRAFT',
        }),
      }),
    );
  });

  it('approves only the latest draft and establishes exact demand in a serializable transaction', async () => {
    const { boqs, tx, transaction } = fixture();
    tx.bOQ.findFirst
      .mockResolvedValueOnce(boq)
      .mockResolvedValueOnce(boq)
      .mockResolvedValueOnce(null);
    await boqs.approve('project', 'draft', 'actor');
    expect(tx.materialDemand.create).toHaveBeenCalledWith({
      data: {
        ...scope,
        boqItemId: item.id,
        materialId: 'material',
        requiredQuantity: d('7.125'),
        source: 'BOQ',
        status: 'OPEN',
      },
    });
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'Serializable',
    });
    tx.bOQ.findFirst
      .mockResolvedValueOnce(boq)
      .mockResolvedValueOnce({ id: 'newer' });
    await expect(boqs.approve('project', 'draft', 'actor')).rejects.toThrow(
      'latest',
    );
  });

  it('preserves previous demand when a revision has procurement or fulfillment history', async () => {
    const { boqs, tx } = fixture();
    tx.bOQ.findFirst
      .mockResolvedValueOnce(boq)
      .mockResolvedValueOnce(boq)
      .mockResolvedValueOnce({ id: 'old' });
    await expect(boqs.approve('project', 'draft', 'actor')).rejects.toThrow(
      'active procurement',
    );
    expect(tx.materialDemand.updateMany).not.toHaveBeenCalled();
    expect(tx.materialDemand.create).not.toHaveBeenCalled();
  });
});

describe('demand-backed procurement', () => {
  const order = {
    purchaseRequestItemId: 'request-line',
    supplierCommitmentId: 'quote',
    orderNumber: 'PO-1',
    quantity: '7',
  };
  it('blocks requests above the remaining decimal demand, and stages valid drafts without ordering', async () => {
    const { procurement, tx } = fixture();
    await expect(
      procurement.createRequest('project', 'actor', {
        demandId: 'demand',
        clientReference: 'ref',
        quantity: '7.001',
      }),
    ).rejects.toThrow('remaining demand');
    await procurement.createRequest('project', 'actor', {
      demandId: 'demand',
      clientReference: 'ref',
      quantity: '7.000',
    });
    expect(tx.purchaseRequest.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          clientReference: 'ref',
          status: 'DRAFT',
          purchaseRequestItems: {
            create: expect.objectContaining({
              requestedQuantity: d(7),
              demandId: 'demand',
            }),
          },
        }),
      }),
    );
    expect(tx.purchaseOrder.create).not.toHaveBeenCalled();
  });

  it('rejects advisory references without a corresponding demand request item', async () => {
    const { procurement, tx } = fixture();
    tx.optimizationOptionLine.findFirst.mockResolvedValue({
      id: 'advisory',
      quantity: d(7),
    });
    await expect(
      procurement.createRequest('project', 'actor', {
        demandId: 'demand',
        clientReference: 'ref',
        quantity: '7',
        optimizationOptionLineId: 'advisory',
      }),
    ).rejects.toThrow('match the demand request item');
    expect(tx.purchaseRequest.create).not.toHaveBeenCalled();
  });

  it('does not allow the requester to approve a manual purchase', async () => {
    const {procurement,tx}=fixture();
    tx.purchaseRequest.findFirst.mockResolvedValue({id:'request',requestedById:'actor',status:'PENDING_APPROVAL'});
    await expect(procurement.transitionRequest('project','request','actor','APPROVED')).rejects.toMatchObject({status:403});
    expect(tx.purchaseRequest.update).not.toHaveBeenCalled();
  });

  it('accepts an authorized separate checker only after submission when no workflow exists',async()=>{
    const {procurement,tx}=fixture();
    const current={id:'request',requestedById:'maker',status:'DRAFT',purchaseRequestItems:[{demandId:'demand'}]};
    tx.purchaseRequest.findFirst.mockResolvedValue(current);
    await procurement.transitionRequest('project','request','maker','PENDING_APPROVAL');
    expect(tx.purchaseRequest.update).toHaveBeenCalledWith({where:{id:'request'},data:{status:'PENDING_APPROVAL'}});
    current.status='PENDING_APPROVAL';
    await procurement.transitionRequest('project','request','checker','APPROVED');
    expect(tx.purchaseRequest.update).toHaveBeenCalledWith({where:{id:'request'},data:{status:'APPROVED'}});
  });

  it('blocks skipping the submitted approval state', async () => {
    const { procurement, tx } = fixture();
    await expect(
      procurement.transitionRequest('project', 'request', 'actor', 'APPROVED'),
    ).rejects.toThrow('Invalid');
    expect(tx.purchaseRequest.update).not.toHaveBeenCalled();
  });

  it('requires a valid active quote and enforces approved request and commitment ceilings', async () => {
    const { procurement, tx } = fixture();
    tx.purchaseOrderItem.aggregate.mockResolvedValueOnce({
      _sum: { orderedQuantity: d('0.001') },
    });
    await expect(
      procurement.createOrder('project', 'actor', order),
    ).rejects.toThrow('remaining request');
    tx.supplierQuantityCommitment.findFirst.mockResolvedValueOnce(null);
    await expect(
      procurement.createOrder('project', 'actor', order),
    ).rejects.toThrow('approved quotation');
    expect(tx.supplierQuantityCommitment.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          expiresAt: { gt: expect.any(Date) },
          revokedAt: null,
          quotation: expect.objectContaining({
            validUntil: { gt: expect.any(Date) },
            unit: 'm3',
          }),
        }),
      }),
    );
    expect(tx.purchaseOrder.create).not.toHaveBeenCalled();
  });

  it('copies quote price, supplier, and currency into a draft requiring explicit issuance', async () => {
    const { procurement, tx, assertPermission } = fixture();
    await procurement.createOrder('project', 'actor', order);
    expect(assertPermission).toHaveBeenCalledWith(
      'actor',
      'procurement.order',
      scope,
    );
    expect(assertPermission.mock.calls.some(
      ([actor, permission, target]) => actor === 'actor' && permission === 'procurement.order' && !target.projectId,
    )).toBe(false);
    expect(tx.purchaseOrder.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'DRAFT',
          supplierId: 'supplier',
          currencyCode: 'SAR',
          purchaseOrderItems: {
            create: expect.objectContaining({
              unitPrice: d('1.23'),
              supplierCommitmentId: 'quote',
            }),
          },
        }),
      }),
    );
    expect(tx.purchaseOrder.update).not.toHaveBeenCalled();
  });

  it('rejects order creation in a project without the project-scoped order grant', async () => {
    const { procurement, tx, assertPermission } = fixture();
    assertPermission.mockImplementation((_actor, _permission, target) => {
      if (target.projectId !== scope.projectId) throw new Error('project grant missing');
    });
    await expect(
      procurement.createOrder('other-project', 'actor', order),
    ).rejects.toThrow('project grant missing');
    expect(tx.purchaseOrder.create).not.toHaveBeenCalled();
  });

  it('rejects a delivery date before supplier readiness when preparing a draft', async () => {
    const { procurement, tx } = fixture();
    const quote = await tx.supplierQuantityCommitment.findFirst();
    tx.supplierQuantityCommitment.findFirst.mockResolvedValue({
      ...quote,
      readyAt: new Date('2099-06-02T00:00:00Z'),
    });
    await expect(
      procurement.createOrder('project', 'actor', {
        ...order,
        expectedDeliveryDate: '2099-06-01',
      }),
    ).rejects.toThrow('before supplier readiness');
    expect(tx.purchaseOrder.create).not.toHaveBeenCalled();
    await expect(
      procurement.createOrder('project', 'actor', {
        ...order,
        expectedDeliveryDate: '2099-06-02',
      }),
    ).resolves.toMatchObject({ status: 'DRAFT' });
  });

  it('rechecks the delivery date before issuing an existing draft', async () => {
    const { procurement, tx } = fixture();
    const quote = await tx.supplierQuantityCommitment.findFirst();
    tx.supplierQuantityCommitment.findFirst.mockResolvedValue({
      ...quote,
      readyAt: new Date('2099-06-03T00:00:00Z'),
    });
    tx.purchaseOrder.findFirst.mockResolvedValue({
      id: 'order',
      status: 'DRAFT',
      supplierId: 'supplier',
      currencyCode: 'SAR',
      expectedDeliveryDate: new Date('2099-06-02T00:00:00Z'),
      purchaseOrderItems: [
        {
          materialId: 'material',
          unit: 'm3',
          orderedQuantity: d(7),
          unitPrice: d('1.23'),
          purchaseRequestItemId: 'request-line',
          supplierCommitmentId: 'quote',
        },
      ],
    });
    await expect(
      procurement.transitionOrder('project', 'order', 'issuer', 'ISSUED'),
    ).rejects.toThrow('before supplier readiness');
    expect(tx.purchaseOrder.update).not.toHaveBeenCalled();
  });
  it('surfaces transaction rejection without returning an unaudited draft', async () => {
    const { procurement, tx } = fixture();
    tx.auditLog.create.mockRejectedValueOnce(new Error('audit failure'));
    await expect(
      procurement.createOrder('project', 'actor', order),
    ).rejects.toThrow('audit failure');
  });

  it('links a matching submitted request in place without creating duplicate demand', async () => {
    const { procurement, tx } = fixture();
    const demand = {
      ...(await tx.materialDemand.findFirst()),
      fulfilledQuantity: d(0),
    };
    tx.purchaseRequestItem.findFirst.mockResolvedValueOnce(null);
    tx.materialDemand.findFirst
      .mockResolvedValueOnce(demand)
      .mockResolvedValueOnce(null);
    tx.materialRequestItem.findFirst.mockResolvedValue({
      requestedQuantity: d('7.125'), request: {siteId:'site'},
    });
    await procurement.linkRequestItem('project', 'actor', 'demand', 'item');
    expect(tx.materialRequestItem.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'item',
          materialId: 'material',
          unit: 'm3',
          request: expect.objectContaining(scope),
        }),
      }),
    );
    expect(tx.materialDemand.update).toHaveBeenCalledWith({
      where: { id: 'demand' },
      data: { requestItemId: 'item', siteId: 'site' },
    });
    expect(tx.materialDemand.create).not.toHaveBeenCalled();
  });

  it('cannot bypass a configured procurement approval workflow', async () => {
    const { procurement, tx } = fixture();
    tx.purchaseRequest.findFirst.mockResolvedValue({
      id: 'request',
      status: 'PENDING_APPROVAL',
    });
    tx.approvalWorkflow.findMany.mockResolvedValue([{ id: 'workflow' }]);
    tx.approvalRequest.findFirst.mockResolvedValue({
      status: 'APPROVED',
      completedAt: null,
    });
    await expect(
      procurement.transitionRequest(
        'project',
        'request',
        'approver',
        'APPROVED',
      ),
    ).rejects.toThrow('Configured procurement workflow approval');
    expect(tx.purchaseRequest.update).not.toHaveBeenCalled();
  });

  it('issues a quote-backed draft explicitly, then marks a fully ordered request', async () => {
    const { procurement, tx, assertPermission } = fixture();
    tx.purchaseOrder.findFirst.mockResolvedValue({
      id: 'order',
      status: 'DRAFT',
      supplierId: 'supplier',
      currencyCode: 'SAR',
      purchaseOrderItems: [
        {
          materialId: 'material',
          unit: 'm3',
          orderedQuantity: d(7),
          unitPrice: d('1.23'),
          purchaseRequestItemId: 'request-line',
          supplierCommitmentId: 'quote',
        },
      ],
    });
    tx.purchaseRequestItem.findUniqueOrThrow.mockResolvedValue({
      purchaseRequest: {
        id: 'request',
        purchaseRequestItems: [{ id: 'request-line', requestedQuantity: d(7) }],
      },
    });
    tx.purchaseOrderItem.aggregate
      .mockResolvedValueOnce({ _sum: { orderedQuantity: d(7) } })
      .mockResolvedValueOnce({ _sum: { orderedQuantity: d(7) } })
      .mockResolvedValueOnce({ _sum: { orderedQuantity: d(7) } });
    tx.purchaseOrder.update.mockResolvedValue({
      id: 'order',
      status: 'ISSUED',
    });
    await procurement.transitionOrder('project', 'order', 'issuer', 'ISSUED');
    expect(assertPermission).toHaveBeenCalledWith(
      'issuer',
      'procurement.issue',
      scope,
    );
    expect(assertPermission.mock.calls.some(
      ([actor, permission, target]) => actor === 'issuer' && permission === 'procurement.issue' && !target.projectId,
    )).toBe(false);
    expect(tx.purchaseOrder.update).toHaveBeenCalledWith({
      where: { id: 'order' },
      data: { status: 'ISSUED', issuedAt: expect.any(Date) },
    });
    expect(tx.purchaseRequest.update).toHaveBeenCalledWith({
      where: { id: 'request' },
      data: { status: 'ORDERED' },
    });
  });

  it('rejects issuing an order through an unauthorized project scope', async () => {
    const { procurement, tx, assertPermission } = fixture();
    assertPermission.mockImplementation((_actor, _permission, target) => {
      if (target.projectId !== scope.projectId) throw new Error('project grant missing');
    });
    await expect(
      procurement.transitionOrder('other-project', 'order', 'issuer', 'ISSUED'),
    ).rejects.toThrow('project grant missing');
    expect(tx.purchaseOrder.findFirst).not.toHaveBeenCalled();
    expect(tx.purchaseOrder.update).not.toHaveBeenCalled();
  });
});

describe('private document handling', () => {
  it.each([
    { ...pdf, originalname: '../estimate.pdf' },
    { ...pdf, originalname: 'estimate.pdf\r\nX-Inject: yes' },
    { ...pdf, mimetype: 'text/html' },
    { ...pdf, buffer: Buffer.from('<script>') },
    { ...pdf, buffer: Buffer.alloc(2 * 1024 * 1024 + 1) },
  ])('rejects invalid names, types, content and size', (file) => {
    expect(() => validatePdf(file)).toThrow('PDF');
  });

  it('stores a private attachment and returns metadata without bytes or a storage reference', async () => {
    const { documents, tx } = fixture();
    const result = await documents.upload(
      'project',
      'actor',
      'boqs',
      'boq',
      {},
      pdf,
    );
    expect(result.fileSizeBytes).toBe(String(pdf.buffer.length));
    expect(tx.documentRecord.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          boqId: 'boq',
          ...scope,
          content: new Uint8Array(pdf.buffer),
        }),
        select: expect.not.objectContaining({
          content: true,
          storageKey: true,
        }),
      }),
    );
    expect(result).not.toHaveProperty('storageKey');
  });

  it('does not cross a document target or create a second successor for a revision', async () => {
    const { documents, tx } = fixture();
    tx.documentRecord.findFirst.mockResolvedValueOnce({
      nextDocument: { id: 'already-revised' },
    });
    await expect(
      documents.upload(
        'project',
        'actor',
        'boqs',
        'boq',
        { previousDocumentId: 'old' },
        pdf,
      ),
    ).rejects.toThrow('latest');
    expect(tx.documentRecord.create).not.toHaveBeenCalled();
    tx.bOQ.findFirst.mockResolvedValueOnce(null);
    await expect(
      documents.download('project', 'actor', 'boqs', 'other-boq', 'doc'),
    ).rejects.toThrow('not found');
    expect(tx.documentRecord.findFirst).toHaveBeenCalledTimes(1);
  });
});

describe('Feature 7 consistency boundaries', () => {
  it('accepts a scoped advisory purchase line without issuing an order or reserving supply', async () => {
    const { procurement, tx, assertPermission } = fixture();
    const original = await tx.materialDemand.findFirst();
    tx.materialDemand.findFirst.mockResolvedValueOnce({
      ...original,
      requestItemId: 'linked-item',
      requestItem: {materialId:'material',unit:'m3',request:{...scope,status:'SUBMITTED'}},
    });
    tx.optimizationOptionLine.findFirst.mockResolvedValueOnce({
      id: 'advisory',
      quantity: d(7),
    });
    await procurement.createRequest('project', 'actor', {
      demandId: 'demand',
      clientReference: 'reference',
      quantity: '6.125',
      optimizationOptionLineId: 'advisory',
    });
    expect(assertPermission).toHaveBeenCalledWith(
      'actor',
      'optimization.read',
      scope,
    );
    expect(assertPermission).toHaveBeenCalledWith(
      'actor',
      'optimization.read',
      { companyId: scope.companyId },
    );
    expect(tx.optimizationOptionLine.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'advisory',
        sourceType: 'SUPPLIER_OFFER',
        supplierMaterialOffer: {
          materialId: 'material',
          supplier: { companyId: 'company' },
        },
        optimizationOption: {
          optimizationRun: {
            companyId: 'company',
            status: 'COMPLETED',
            requestItemId: 'linked-item',
            requestItem: { materialId: 'material', request: scope },
          },
        },
      },
    });
    expect(tx.purchaseRequest.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'DRAFT',
          purchaseRequestItems: {
            create: expect.objectContaining({
              optimizationOptionLineId: 'advisory',
              requestedQuantity: d('6.125'),
            }),
          },
        }),
      }),
    );
    expect(tx.purchaseOrder.create).not.toHaveBeenCalled();
  });

  it.each(['P2002', 'P2034'])(
    'reports database uniqueness or serialization conflicts as 409 (%s)',
    async (code) => {
      const { boqs, tx, transaction } = fixture();
      transaction.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('synthetic conflict', {
          code,
          clientVersion: 'test',
        }),
      );
      await expect(
        boqs.create('project', 'actor', { ...input, code: 'BQ' }),
      ).rejects.toMatchObject({ status: 409 });
      expect(tx.auditLog.create).not.toHaveBeenCalled();
    },
  );

  it('maps the PostgreSQL adapter transaction write conflict to 409', async () => {
    const { boqs, tx, transaction } = fixture();
    transaction.mockRejectedValueOnce(
      Object.assign(new Error('serialization conflict'), {
        cause: { kind: 'TransactionWriteConflict' },
      }),
    );
    await expect(
      boqs.create('project', 'actor', { ...input, code: 'BQ' }),
    ).rejects.toMatchObject({ status: 409 });
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('uses a single serializable transaction for PDF bytes, revision metadata and audit', async () => {
    const { documents, tx, transaction } = fixture();
    tx.documentRecord.findFirst.mockResolvedValueOnce({ nextDocument: null });
    tx.auditLog.create.mockRejectedValueOnce(new Error('audit failed'));
    await expect(
      documents.upload(
        'project',
        'actor',
        'boqs',
        'boq',
        { previousDocumentId: 'old' },
        pdf,
      ),
    ).rejects.toThrow('audit failed');
    expect(transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function), {
      isolationLevel: 'Serializable',
    });
    expect(tx.documentRecord.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          previousDocumentId: 'old',
          content: new Uint8Array(pdf.buffer),
        }),
      }),
    );
    expect(tx.auditLog.create).toHaveBeenCalledTimes(1);
  });
});
