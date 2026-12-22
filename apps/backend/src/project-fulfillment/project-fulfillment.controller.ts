import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request } from 'express';
import { BoqService } from './boq.service.js';
import { ProcurementService } from './procurement.service.js';
import {
  ProjectDocumentsService,
  maxDocumentBytes,
  type IncomingDocument,
} from './project-documents.service.js';
import {
  CreateBoqDto,
  ReviseBoqDto,
  CreatePurchaseRequestDto,
  LinkDemandRequestDto,
  PurchaseRequestTransitionDto,
  PurchaseReceiptDto,
  CreatePurchaseOrderDto,
  PurchaseOrderTransitionDto,
  UploadDocumentDto,
  documentTargets,
  type DocumentTarget,
} from './project-fulfillment.dto.js';

type Authenticated = Request & { user: { id: string } };

@Controller('projects/:projectId')
export class ProjectFulfillmentController {
  constructor(
    private readonly boqs: BoqService,
    private readonly procurement: ProcurementService,
    private readonly documents: ProjectDocumentsService,
  ) {}

  @Get('boqs')
  listBoqs(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: Authenticated,
  ) {
    return this.boqs.list(project, req.user.id);
  }

  @Get('boqs/:id')
  readBoq(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Authenticated,
  ) {
    return this.boqs.read(project, id, req.user.id);
  }

  @Post('boqs')
  createBoq(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: Authenticated,
    @Body() input: CreateBoqDto,
  ) {
    return this.boqs.create(project, req.user.id, input);
  }

  @Post('boqs/:id/revisions')
  reviseBoq(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Authenticated,
    @Body() input: ReviseBoqDto,
  ) {
    return this.boqs.revise(project, id, req.user.id, input);
  }

  @Post('boqs/:id/approve')
  approveBoq(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Authenticated,
  ) {
    return this.boqs.approve(project, id, req.user.id);
  }

  @Get('purchase-requests')
  listRequests(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: Authenticated,
  ) {
    return this.procurement.listRequests(project, req.user.id);
  }

  @Post('material-demands/:id/request-link')
  linkRequestItem(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Authenticated,
    @Body() input: LinkDemandRequestDto,
  ) {
    return this.procurement.linkRequestItem(
      project,
      req.user.id,
      id,
      input.requestItemId,
    );
  }
  @Post('purchase-requests')
  createRequest(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: Authenticated,
    @Body() input: CreatePurchaseRequestDto,
  ) {
    return this.procurement.createRequest(project, req.user.id, input);
  }

  @Patch('purchase-requests/:id/status')
  transitionRequest(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Authenticated,
    @Body() input: PurchaseRequestTransitionDto,
  ) {
    return this.procurement.transitionRequest(
      project,
      id,
      req.user.id,
      input.status, input.stepId, input.reason,
    );
  }

  @Get('purchase-requests/:id/approval')
  approval(@Param('projectId', ParseUUIDPipe) project: string,
    @Param('id', ParseUUIDPipe) id: string, @Req() req: Authenticated) {
    return this.procurement.approval(project, id, req.user.id);
  }

  @Post('purchase-orders/:id/receipts')
  receive(@Param('projectId', ParseUUIDPipe) project: string,
    @Param('id', ParseUUIDPipe) id: string, @Req() req: Authenticated,
    @Body() input: PurchaseReceiptDto) {
    return this.procurement.receive(project, id, req.user.id, input);
  }

  @Get('purchase-orders')
  listOrders(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: Authenticated,
  ) {
    return this.procurement.listOrders(project, req.user.id);
  }

  @Post('purchase-orders')
  createOrder(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Req() req: Authenticated,
    @Body() input: CreatePurchaseOrderDto,
  ) {
    return this.procurement.createOrder(project, req.user.id, input);
  }

  @Patch('purchase-orders/:id/status')
  transitionOrder(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Authenticated,
    @Body() input: PurchaseOrderTransitionDto,
  ) {
    return this.procurement.transitionOrder(
      project,
      id,
      req.user.id,
      input.status,
    );
  }

  @Get('documents/:target/:targetId')
  listDocuments(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Param('target') target: string,
    @Param('targetId', ParseUUIDPipe) targetId: string,
    @Req() req: Authenticated,
  ) {
    return this.documents.list(
      project,
      req.user.id,
      this.documentTarget(target),
      targetId,
    );
  }

  @Post('documents/:target/:targetId')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: maxDocumentBytes,
        files: 1,
        fields: 2,
        fieldSize: 256,
      },
    }),
  )
  uploadDocument(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Param('target') target: string,
    @Param('targetId', ParseUUIDPipe) targetId: string,
    @Req() req: Authenticated,
    @Body() input: UploadDocumentDto,
    @UploadedFile() file?: IncomingDocument,
  ) {
    return this.documents.upload(
      project,
      req.user.id,
      this.documentTarget(target),
      targetId,
      input,
      file,
    );
  }

  @Get('documents/:target/:targetId/:documentId/content')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  downloadDocument(
    @Param('projectId', ParseUUIDPipe) project: string,
    @Param('target') target: string,
    @Param('targetId', ParseUUIDPipe) targetId: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @Req() req: Authenticated,
  ) {
    return this.documents.download(
      project,
      req.user.id,
      this.documentTarget(target),
      targetId,
      documentId,
    );
  }

  private documentTarget(target: string): DocumentTarget {
    if (!documentTargets.includes(target as DocumentTarget))
      throw new BadRequestException('Unsupported document target');
    return target as DocumentTarget;
  }
}
