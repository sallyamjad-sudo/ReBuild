import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  StreamableFile,
} from '@nestjs/common';
import { AuthorizationService } from '../auth/authorization.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type {
  DocumentTarget,
  UploadDocumentDto,
} from './project-fulfillment.dto.js';
import {
  ProjectWorkflowService,
  type ProjectScope,
} from './project-workflow.service.js';

export const maxDocumentBytes = 2 * 1024 * 1024;
export type IncomingDocument = {
  originalname: string;
  mimetype: string;
  buffer: Buffer;
};
const metadata = {
  id: true,
  projectId: true,
  documentType: true,
  originalFileName: true,
  mimeType: true,
  fileSizeBytes: true,
  uploadedAt: true,
  uploadedById: true,
  previousDocumentId: true,
} as const;
const targetField = {
  boqs: 'boqId',
  'purchase-requests': 'purchaseRequestId',
  'purchase-orders': 'purchaseOrderId',
  'supplier-quotations': 'supplierQuotationId',
} as const;

export function validatePdf(file: IncomingDocument | undefined) {
  if (
    !file ||
    file.mimetype !== 'application/pdf' ||
    !/^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,119}\.pdf$/i.test(file.originalname) ||
    file.originalname.includes('..') ||
    file.buffer.length > maxDocumentBytes ||
    !/^%PDF-\d\.\d(?:\r\n|\n|\r)/.test(
      file.buffer.subarray(0, 16).toString('latin1'),
    ) ||
    !/%%EOF\s*$/.test(file.buffer.subarray(-1024).toString('latin1'))
  )
    throw new BadRequestException(
      'Provide a PDF up to 2 MiB with a safe filename',
    );
  return file;
}

@Injectable()
export class ProjectDocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workflow: ProjectWorkflowService,
    private readonly authorization: AuthorizationService,
  ) {}

  async list(
    projectId: string,
    userId: string,
    target: DocumentTarget,
    targetId: string,
  ) {
    const scope = await this.scope(projectId, userId, 'documents.read', target);
    await this.assertTarget(this.prisma, scope, target, targetId);
    const records = await this.prisma.documentRecord.findMany({
      where: { ...scope, [targetField[target]]: targetId },
      select: metadata,
      orderBy: [{ uploadedAt: 'desc' }, { id: 'desc' }],
    });
    return records.map((record) => ({
      ...record,
      fileSizeBytes: record.fileSizeBytes.toString(),
    }));
  }

  async upload(
    projectId: string,
    userId: string,
    target: DocumentTarget,
    targetId: string,
    input: UploadDocumentDto,
    incoming?: IncomingDocument,
  ) {
    const scope = await this.scope(
      projectId,
      userId,
      'documents.write',
      target,
    );
    const file = validatePdf(incoming);
    if (input.kind && target !== 'purchase-orders')
      throw new BadRequestException(
        'Delivery and invoice attachments require a purchase order',
      );
    const kind =
      input.kind ??
      (target === 'boqs'
        ? 'BOQ'
        : target === 'purchase-orders'
          ? 'PURCHASE_ORDER'
          : 'OTHER');
    return this.workflow.transaction(async (tx) => {
      await this.assertTarget(tx, scope, target, targetId);
      if (input.previousDocumentId) {
        const previous = await tx.documentRecord.findFirst({
          where: {
            id: input.previousDocumentId,
            ...scope,
            [targetField[target]]: targetId,
            documentType: kind,
          },
          select: { nextDocument: { select: { id: true } } },
        });
        if (!previous || previous.nextDocument)
          throw new ConflictException(
            'Document revision must reference the latest version of the same target and kind',
          );
      }
      const record = await tx.documentRecord.create({
        data: {
          ...scope,
          [targetField[target]]: targetId,
          previousDocumentId: input.previousDocumentId,
          uploadedById: userId,
          documentType: kind,
          uploadedAt: new Date(),
          originalFileName: file.originalname,
          storageKey: 'private-db/' + randomUUID(),
          mimeType: 'application/pdf',
          fileSizeBytes: BigInt(file.buffer.length),
          content: new Uint8Array(file.buffer),
        },
        select: metadata,
      });
      await this.workflow.audit(
        tx,
        scope,
        userId,
        'document.upload',
        'DocumentRecord',
        record.id,
      );
      return { ...record, fileSizeBytes: record.fileSizeBytes.toString() };
    });
  }

  async download(
    projectId: string,
    userId: string,
    target: DocumentTarget,
    targetId: string,
    documentId: string,
  ) {
    const scope = await this.scope(projectId, userId, 'documents.read', target);
    await this.assertTarget(this.prisma, scope, target, targetId);
    const record = await this.prisma.documentRecord.findFirst({
      where: { id: documentId, ...scope, [targetField[target]]: targetId },
      select: { content: true, originalFileName: true, mimeType: true },
    });
    if (!record?.content || record.mimeType !== 'application/pdf')
      throw new NotFoundException('Document content not found');
    const file = validatePdf({
      originalname: record.originalFileName,
      mimetype: record.mimeType,
      buffer: Buffer.from(record.content),
    });
    return new StreamableFile(file.buffer, {
      type: file.mimetype,
      disposition: 'attachment; filename="' + file.originalname + '"',
    });
  }

  private async scope(
    projectId: string,
    userId: string,
    permission: string,
    target: DocumentTarget,
  ) {
    const scope = await this.workflow.scope(projectId, userId, permission);
    if (target === 'supplier-quotations')
      await this.authorization.assertPermission(userId, permission, {
        companyId: scope.companyId,
      });
    return scope;
  }

  private async assertTarget(
    db: Prisma.TransactionClient,
    scope: ProjectScope,
    target: DocumentTarget,
    id: string,
  ) {
    const select = { id: true } as const;
    const entity =
      target === 'boqs'
        ? await db.bOQ.findFirst({
            where: { id, projectId: scope.projectId },
            select,
          })
        : target === 'purchase-requests'
          ? await db.purchaseRequest.findFirst({
              where: { id, ...scope },
              select,
            })
          : target === 'purchase-orders'
            ? await db.purchaseOrder.findFirst({
                where: { id, ...scope },
                select,
              })
            : await db.supplierQuotation.findFirst({
                where: {
                  id,
                  offer: { supplier: { companyId: scope.companyId } },
                  commitments: {
                    some: {
                      procurementLines: { some: { purchaseOrder: scope } },
                    },
                  },
                },
                select,
              });
    if (!entity)
      throw new NotFoundException('Document target not found in project');
  }
}
