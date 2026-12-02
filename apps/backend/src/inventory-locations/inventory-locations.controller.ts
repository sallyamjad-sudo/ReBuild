
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';

import { InventoryLocationsService } from './inventory-locations.service.js';

type AuthenticatedRequest = Request & {
  user?: {
    id: string;
    email: string;
  };
};

@Controller('inventory-locations')
export class InventoryLocationsController {
  constructor(
    private readonly inventoryLocationsService: InventoryLocationsService,
  ) {}

  @Post()
  create(
    @Req() request: AuthenticatedRequest,
    @Body() body: Parameters<InventoryLocationsService['create']>[0],
  ) {
    return this.inventoryLocationsService.create(
      body,
      request.user?.id,
    );
  }

  @Get()
  findAll(
    @Req() request: AuthenticatedRequest,
    @Query('companyId') companyId?: string,
  ) {
    return this.inventoryLocationsService.findAll(
      companyId,
      request.user?.id,
    );
  }

  @Get(':id')
  findOne(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.inventoryLocationsService.findOne(
      id,
      request.user?.id,
    );
  }

  @Patch(':id')
  update(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: Parameters<InventoryLocationsService['update']>[1],
  ) {
    return this.inventoryLocationsService.update(
      id,
      body,
      request.user?.id,
    );
  }

  @Delete(':id')
  remove(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.inventoryLocationsService.remove(
      id,
      request.user?.id,
    );
  }
}
