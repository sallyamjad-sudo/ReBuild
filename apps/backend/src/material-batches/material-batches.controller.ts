import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/authenticated-request.js';
import { MaterialBatchesService } from './material-batches.service.js';

@Controller('material-batches')
export class MaterialBatchesController {
  constructor(private readonly batches: MaterialBatchesService) {}

  @Post()
  create(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    return this.batches.create(request.user.id, body);
  }

  @Get()
  list(
    @Req() request: AuthenticatedRequest,
    @Query('materialId') materialId?: string,
    @Query('companyId') companyId?: string,
  ) {
    return this.batches.findAll(request.user.id, materialId, companyId);
  }

  @Get('suppliers')
  suppliers(@Req() request: AuthenticatedRequest, @Query('companyId', ParseUUIDPipe) companyId: string) {
    return this.batches.suppliers(request.user.id, companyId);
  }

  @Get(':id')
  detail(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.batches.findOne(request.user.id, id);
  }

  @Patch(':id')
  update(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.batches.update(request.user.id, id, body);
  }

  @Delete(':id')
  remove(): never {
    throw new ForbiddenException(
      'Material batches are retained for traceability',
    );
  }
}
