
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

import { ProjectAllocationsService } from './project-allocations.service.js';

type AuthenticatedRequest = Request & {
  user?: {
    id: string;
    email?: string;
  };
};

type CreateAllocationBody = {
  inventoryStockId?: string;
  projectId?: string;
  quantity?: string | number;
};

type UpdateAllocationBody = {
  quantity?: string | number;
};

@Controller('project-allocations')
export class ProjectAllocationsController {
  constructor(
    private readonly allocationsService: ProjectAllocationsService,
  ) {}

  @Post()
  create(
    @Body() body: CreateAllocationBody,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.allocationsService.create(
      body,
      request.user?.id,
    );
  }

  @Get()
  findAll(
    @Query('projectId') projectId: string | undefined,
    @Query('inventoryStockId') inventoryStockId: string | undefined,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.allocationsService.findAll(
      projectId,
      inventoryStockId,
      request.user?.id,
    );
  }

  @Get(':id')
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.allocationsService.findOne(
      id,
      request.user?.id,
    );
  }

  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateAllocationBody,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.allocationsService.update(
      id,
      body,
      request.user?.id,
    );
  }

  @Delete(':id')
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.allocationsService.remove(
      id,
      request.user?.id,
    );
  }
}
