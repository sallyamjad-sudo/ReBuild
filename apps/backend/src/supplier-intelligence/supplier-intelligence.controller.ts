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
import { CompareSuppliersDto } from './supplier-intelligence.dto.js';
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

  @Get('projects/:projectId/suppliers/:supplierId/scorecard')
  scorecard(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('supplierId', ParseUUIDPipe) supplierId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.intelligence.scorecard(req.user.id, projectId, supplierId);
  }
}
