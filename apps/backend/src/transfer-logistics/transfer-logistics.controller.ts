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
import { TransferLogisticsService } from './transfer-logistics.service.js';

type AuthenticatedRequest = Request & { user: { id: string } };

@Controller('transfer-logistics')
export class TransferLogisticsController {
  constructor(private readonly logistics: TransferLogisticsService) {}

  @Get('driver/shipments')
  driver(@Req() req: AuthenticatedRequest) {
    return this.logistics.driverList(req.user.id);
  }

  @Get('driver/shipments/:id')
  driverDetail(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.logistics.detail(req.user.id, id, true);
  }

  @Post('driver/shipments/:id/start')
  startTrip(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.logistics.startTrip(req.user.id, id);
  }

  @Get('transfers/:id/drivers')
  drivers(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.logistics.drivers(req.user.id, id);
  }

  @Post('transfers/:id/driver')
  assign(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.logistics.assign(req.user.id, id, body);
  }

  @Post('transfers/:id/receipts')
  receipt(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.logistics.receipt(req.user.id, id, body);
  }

  @Get()
  list(
    @Req() request: AuthenticatedRequest,
    @Query() query: Record<string, unknown>,
  ) {
    return this.logistics.list(request.user.id, query);
  }

  @Get('request-items/:id')
  workspace(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.logistics.workspace(request.user.id, id);
  }

  @Post('request-items/:id/transfers')
  create(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.logistics.create(request.user.id, id, body);
  }

  @Get('transfers/:id')
  detail(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.logistics.detail(request.user.id, id);
  }

  @Post('transfers/:id/actions')
  act(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.logistics.act(request.user.id, id, body);
  }

  @Post('transfers/:id/position')
  report(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.logistics.report(request.user.id, id, body);
  }
}
