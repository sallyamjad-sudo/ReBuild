import { NotificationsService } from '../src/notifications/notifications.service.js';
import { StockMovementsService } from '../src/stock-movements/stock-movements.service.js';
import { membershipFixture } from './membership-fixture.js';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthorizationService } from '../src/auth/authorization.service.js';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { BoqService } from '../src/project-fulfillment/boq.service.js';
import { ProcurementService } from '../src/project-fulfillment/procurement.service.js';
import { ProjectDocumentsService } from '../src/project-fulfillment/project-documents.service.js';
import { ProjectFulfillmentController } from '../src/project-fulfillment/project-fulfillment.controller.js';
import { ProjectWorkflowService } from '../src/project-fulfillment/project-workflow.service.js';

const projectId = '550e8400-e29b-41d4-a716-446655440001';
const otherProject = '550e8400-e29b-41d4-a716-446655440002';
const otherCompanyProject = '550e8400-e29b-41d4-a716-446655440003';
const resource = '550e8400-e29b-41d4-a716-446655440004';
const base = '/projects/' + projectId;
const pdf = Buffer.from('%PDF-1.7\nSynthetic document\n%%EOF\n');

describe('Feature 7 scoped HTTP workflows', () => {
  let app: INestApplication;
  let token: string;
  let permissions: string[];
  const boqList = vi.fn().mockResolvedValue([]);
  const createDocument = vi
    .fn()
    .mockResolvedValue({ id: resource, fileSizeBytes: BigInt(pdf.length) });
  const content = vi.fn().mockResolvedValue({
    originalFileName: 'estimate.pdf',
    mimeType: 'application/pdf',
    content: pdf,
  });
  const documentTarget = vi.fn().mockResolvedValue({ id: resource });
  const receiptInput = {
    batchId:resource, locationId:resource, requestKey:resource,
    usable:'1.250', damaged:'0', quarantined:'0',
  };
  const client = {
    purchaseOrder: { findFirst:vi.fn().mockResolvedValue(null) },
    inventoryLocation: { findFirst:vi.fn().mockResolvedValue(null) },
    user: {
      findUnique: vi.fn().mockResolvedValue({ id: 'user', status: 'ACTIVE' }),
    },
    project: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({
        companyId:
          where.id === otherCompanyProject ? 'other-company' : 'company',
      })),
    },
    companyMember: membershipFixture(vi.fn(
        async ({
          where,
        }: {
          where: { companyId_userId: { companyId: string } };
        }) => {
          if (where.companyId_userId.companyId !== 'company') return null;
          return {
            status: 'ACTIVE',
            company: { status: 'ACTIVE' },
            roleAssignments: [
              {
                scopeType: 'PROJECT',
                projectId,
                expiresAt: null,
                role: {
                  isActive: true,
                  companyId: 'company',
                  rolePermissions: permissions.map((code) => ({
                    permission: { code, isActive: true },
                  })),
                },
              },
            ],
          };
        },
      )),
    bOQ: { findMany: boqList, findFirst: documentTarget },
    documentRecord: { create: createDocument, findFirst: content },
    auditLog: { create: vi.fn() },
    $transaction: async (work: (db: object) => Promise<unknown>) =>
      work(client),
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    permissions = [
      'boq.read',
      'boq.write',
      'documents.read',
      'documents.write',
    ];
    const mod = await Test.createTestingModule({
      imports: [
        JwtModule.register({ secret: 'synthetic-feature7-test-secret' }),
      ],
      controllers: [ProjectFulfillmentController],
      providers: [
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: PrismaService, useValue: client },
        AuthorizationService,
        ProjectWorkflowService,
        BoqService,
        ProcurementService, NotificationsService, StockMovementsService,
        ProjectDocumentsService,
      ],
    }).compile();
    token = mod.get(JwtService).sign({ sub: 'user' });
    app = mod.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: false },
      }),
    );
    await app.init();
  });

  afterEach(async () => {
    await app?.close();
  });

  it('requires a receipt grant even for a user with other procurement rights',async()=>{
    permissions=['procurement.read','procurement.write','procurement.approve','procurement.issue'];
    await request(app.getHttpServer()).post(base+'/purchase-orders/'+resource+'/receipts')
      .auth(token,{type:'bearer'}).send(receiptInput).expect(403);
    expect(client.purchaseOrder.findFirst).not.toHaveBeenCalled();
  });

  it.each([otherProject,otherCompanyProject])('refuses cross-scope receipt for %s before order lookup',async(project)=>{
    permissions=['procurement.receive','inventory_stock.create','stock_movement.create'];
    await request(app.getHttpServer()).post('/projects/'+project+'/purchase-orders/'+resource+'/receipts')
      .auth(token,{type:'bearer'}).send(receiptInput).expect(403);
    expect(client.purchaseOrder.findFirst).not.toHaveBeenCalled();
  });

  it('checks receipt shape and order ownership without posting',async()=>{
    permissions=['procurement.receive','inventory_stock.create','stock_movement.create'];
    const post=(id:string,body:object)=>request(app.getHttpServer()).post(base+'/purchase-orders/'+id+'/receipts')
      .auth(token,{type:'bearer'}).send(body);
    await post('invalid',receiptInput).expect(400);
    await post(resource,{...receiptInput,requestKey:'invalid'}).expect(400);
    await post(resource,{...receiptInput,damaged:'-1'}).expect(400);
    expect(client.purchaseOrder.findFirst).not.toHaveBeenCalled();
    await post(resource,receiptInput).expect(404);
    expect(client.purchaseOrder.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where:expect.objectContaining({id:resource,projectId,companyId:'company'}),
    }));
  });

  it('requires valid JWT and a project-scoped permission', async () => {
    await request(app.getHttpServer())
      .get(base + '/boqs')
      .expect(401);
    await request(app.getHttpServer())
      .get(base + '/boqs')
      .set('Authorization', 'Bearer invalid')
      .expect(401);
    permissions = [];
    await request(app.getHttpServer())
      .get(base + '/boqs')
      .set('Authorization', 'Bearer ' + token)
      .expect(403);
    expect(boqList).not.toHaveBeenCalled();
  });

  it.each([otherProject, otherCompanyProject])(
    'rejects a different project / tenant (%s)',
    async (project) => {
      await request(app.getHttpServer())
        .get('/projects/' + project + '/boqs')
        .set('Authorization', 'Bearer ' + token)
        .expect(403);
      expect(boqList).not.toHaveBeenCalled();
    },
  );

  it('reads BOQs only for the authorized project', async () => {
    await request(app.getHttpServer())
      .get(base + '/boqs')
      .set('Authorization', 'Bearer ' + token)
      .expect(200, []);
    expect(boqList).toHaveBeenCalledWith(
      expect.objectContaining({ where: { projectId } }),
    );
  });

  it.each([
    { quantity: '0' },
    { quantity: '1.0001' },
    { quantity: '-5' },
    { companyId: 'injected' },
  ])(
    'rejects invalid BOQ quantities or injected scope (%j)',
    async (override) => {
      await request(app.getHttpServer())
        .post(base + '/boqs')
        .set('Authorization', 'Bearer ' + token)
        .send({
          code: 'BQ',
          title: 'Test',
          items: [
            {
              itemCode: 'L',
              materialId: resource,
              quantity: '1',
              unit: 'm3',
              description: 'Test line',
              ...override,
            },
          ],
        })
        .expect(400);
    },
  );

  it('validates procurement quantities and rejects client-supplied order pricing', async () => {
    await request(app.getHttpServer())
      .post(base + '/purchase-requests')
      .set('Authorization', 'Bearer ' + token)
      .send({ clientReference: 'REQ-1', demandId: resource, quantity: '0' })
      .expect(400);
    await request(app.getHttpServer())
      .post(base + '/purchase-orders')
      .set('Authorization', 'Bearer ' + token)
      .send({
        orderNumber: 'PO-1',
        purchaseRequestItemId: resource,
        supplierCommitmentId: resource,
        quantity: '1',
        unitPrice: '0.01',
      })
      .expect(400);
  });

  it('accepts authorized PDF uploads while concealing bytes and the storage key', async () => {
    const response = await request(app.getHttpServer())
      .post(base + '/documents/boqs/' + resource)
      .set('Authorization', 'Bearer ' + token)
      .attach('file', pdf, {
        filename: 'estimate.pdf',
        contentType: 'application/pdf',
      })
      .expect(201);
    expect(response.body).toEqual({
      id: resource,
      fileSizeBytes: String(pdf.length),
    });
    expect(createDocument).toHaveBeenCalledTimes(1);
  });

  it('blocks unauthorized document uploads and quotation reads outside company scope', async () => {
    await request(app.getHttpServer())
      .post('/projects/' + otherProject + '/documents/boqs/' + resource)
      .set('Authorization', 'Bearer ' + token)
      .attach('file', pdf, {
        filename: 'estimate.pdf',
        contentType: 'application/pdf',
      })
      .expect(403);
    await request(app.getHttpServer())
      .get(base + '/documents/supplier-quotations/' + resource)
      .set('Authorization', 'Bearer ' + token)
      .expect(403);
    expect(createDocument).not.toHaveBeenCalled();
  });

  it('rejects a non-PDF payload claiming to be a PDF', async () => {
    await request(app.getHttpServer())
      .post(base + '/documents/boqs/' + resource)
      .set('Authorization', 'Bearer ' + token)
      .attach('file', Buffer.from('<script>'), {
        filename: 'estimate.pdf',
        contentType: 'application/pdf',
      })
      .expect(400);
    expect(createDocument).not.toHaveBeenCalled();
  });

  it('serves the PDF as a private attachment from the authorized nested resource', async () => {
    await request(app.getHttpServer())
      .get(base + '/documents/boqs/' + resource + '/' + resource + '/content')
      .set('Authorization', 'Bearer ' + token)
      .expect('Cache-Control', 'private, no-store')
      .expect('X-Content-Type-Options', 'nosniff')
      .expect('Content-Disposition', 'attachment; filename="estimate.pdf"')
      .expect(200);
    expect(content).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: resource,
          boqId: resource,
          projectId,
          companyId: 'company',
        },
      }),
    );
  });

  it.each([
    [2 * 1024 * 1024, 201],
    [2 * 1024 * 1024 + 1, 413],
  ])(
    'enforces the inclusive PDF upload size limit (%s bytes)',
    async (bytes, status) => {
      const large = Buffer.alloc(bytes, 32);
      pdf.subarray(0, 9).copy(large);
      Buffer.from('%%EOF\n').copy(large, bytes - 6);
      await request(app.getHttpServer())
        .post(base + '/documents/boqs/' + resource)
        .set('Authorization', 'Bearer ' + token)
        .attach('file', large, {
          filename: 'estimate.pdf',
          contentType: 'application/pdf',
        })
        .expect(status);
      expect(createDocument).toHaveBeenCalledTimes(status === 201 ? 1 : 0);
    },
  );

  it.each([otherProject, otherCompanyProject])(
    'denies document content outside the authorized project (%s)',
    async (project) => {
      await request(app.getHttpServer())
        .get(
          '/projects/' +
            project +
            '/documents/boqs/' +
            resource +
            '/' +
            resource +
            '/content',
        )
        .set('Authorization', 'Bearer ' + token)
        .expect(403);
      expect(content).not.toHaveBeenCalled();
    },
  );

  it('does not fetch document bytes without documents.read', async () => {
    permissions = ['documents.write'];
    await request(app.getHttpServer())
      .get(base + '/documents/boqs/' + resource + '/' + resource + '/content')
      .set('Authorization', 'Bearer ' + token)
      .expect(403);
    expect(content).not.toHaveBeenCalled();
  });
});
