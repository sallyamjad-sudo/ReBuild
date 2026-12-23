import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApproveSupplierQuotationDto, CompareSuppliersDto, CreateSupplierQuotationDto } from './supplier-intelligence.dto.js';
import { SupplierIntelligenceService } from './supplier-intelligence.service.js';

type AuthenticatedRequest = Request & { user: { id: string } };

@Controller()
export class SupplierIntelligenceController {
  constructor(private readonly intelligence: SupplierIntelligenceService) {}

  @Post('companies/:companyId/supplier-intelligence/compare')
  compare(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Req() req: AuthenticatedRequest,
    @Body() input: CompareSuppliersDto,
  ) {
    return this.intelligence.compare(req.user.id, companyId, input);
  }

  @Post('companies/:companyId/supplier-intelligence/quotations')
  createQuotation(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Req() req: AuthenticatedRequest,
    @Body() input: CreateSupplierQuotationDto,
  ) {
    return this.intelligence.createQuotation(req.user.id, companyId, input);
  }

  @Post('companies/:companyId/supplier-intelligence/quotations/:id/approve')
  approveQuotation(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('id', ParseUUIDPipe) quotationId: string,
    @Req() req: AuthenticatedRequest,
    @Body() input: ApproveSupplierQuotationDto,
  ) {
    return this.intelligence.approveQuotation(req.user.id, companyId, quotationId, input.reason);
  }

  @Get('projects/:projectId/suppliers/:supplierId/scorecard')
  scorecard(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('supplierId', ParseUUIDPipe) supplierId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.intelligence.scorecard(req.user.id, projectId, supplierId);
  }
}
