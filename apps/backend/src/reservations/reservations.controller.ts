
import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';

import type { Request } from 'express';

import { ReservationsService } from './reservations.service.js';

type AuthenticatedRequest = Request & {
  user?: {
    id: string;
    email?: string;
  };
};

type CreateReservationBody = {
  requestItemId?: string;
  inventoryStockId?: string;
  projectAllocationId?: string | null;
  quantity?: string | number;
  expiresAt?: string | null;
};

type CloseReservationBody = {
  status?: 'RELEASED' | 'CANCELLED';
};

@Controller('reservations')
export class ReservationsController {
  constructor(
    private readonly reservationsService: ReservationsService,
  ) {}

  @Post()
  create(
    @Body() body: CreateReservationBody,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.reservationsService.create(
      body,
      request.user?.id,
    );
  }

  @Get()
  findAll(
    @Query('requestItemId') requestItemId: string | undefined,
    @Query('inventoryStockId') inventoryStockId: string | undefined,
    @Query('status') status: string | undefined,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.reservationsService.findAll(
      requestItemId,
      inventoryStockId,
      status,
      request.user?.id,
    );
  }

  @Get(':id')
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.reservationsService.findOne(
      id,
      request.user?.id,
    );
  }

  @Patch(':id/close')
  close(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CloseReservationBody,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.reservationsService.close(
      id,
      body,
      request.user?.id,
    );
  }
}
