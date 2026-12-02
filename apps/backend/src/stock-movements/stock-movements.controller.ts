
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

import { StockMovementsService } from './stock-movements.service.js';

type AuthenticatedRequest = Request & {
  user?: {
    id: string;
    email?: string;
  };
};

type CreateMovementBody = {
  inventoryStockId?: string;
  movementType?: 'RECEIPT' | 'ISSUE';
  quantity?: string | number;
};

@Controller('stock-movements')
export class StockMovementsController {
  constructor(
    private readonly movementsService: StockMovementsService,
  ) {}

  @Post()
  create(
    @Body() body: CreateMovementBody,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.movementsService.create(
      body,
      request.user?.id,
    );
  }

  @Get()
  findAll(
    @Query('batchId') batchId: string | undefined,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.movementsService.findAll(
      batchId,
      request.user?.id,
    );
  }

  @Get(':id')
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.movementsService.findOne(
      id,
      request.user?.id,
    );
  }
}
