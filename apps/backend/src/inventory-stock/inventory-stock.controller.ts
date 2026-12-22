import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';

import { InventoryStockService } from './inventory-stock.service.js';
import { fields, uuid } from '../projects/project-input.js';

type AuthenticatedRequest = Request & {
  user?: {
    id: string;
    email: string;
  };
};

@Controller('inventory-stock')
export class InventoryStockController {
  constructor(
    private readonly stockService: InventoryStockService,
  ) {}

  @Post()
  create(
    @Req() request: AuthenticatedRequest,
    @Body() input: unknown,
  ) {
    const body = fields(input, ['batchId', 'locationId', 'requestKey']);
    return this.stockService.create({
      batchId: uuid(body.batchId, 'batchId'), locationId: uuid(body.locationId, 'locationId'),
      requestKey: body.requestKey === undefined ? undefined : uuid(body.requestKey, 'requestKey'),
    }, request.user?.id);
  }

  @Get()
  findAll(
    @Req() request: AuthenticatedRequest,
    @Query('locationId') locationId?: string,
    @Query('batchId') batchId?: string,
  ) {
    return this.stockService.findAll(
      request.user?.id,
      locationId,
      batchId,
    );
  }

  @Get('summary')
  getSummary(
    @Req() request: AuthenticatedRequest,
    @Query('locationId') locationId?: string,
  ) {
    return this.stockService.getSummary(
      request.user?.id,
      locationId,
    );
  }

  @Get(':id')
  findOne(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.stockService.findOne(id, request.user?.id);
  }
}
