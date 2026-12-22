import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/authenticated-request.js';
import { InventoryControlService } from './inventory-control.service.js';
import { InventoryReadService } from './inventory-read.service.js';

@Controller('inventory')
export class InventoryController {
  constructor(
    private readonly reads: InventoryReadService,
    private readonly control: InventoryControlService,
  ) {}

  @Get('context')
  context(@Req() req: AuthenticatedRequest) {
    return this.reads.context(req.user.id);
  }

  @Get('overview')
  overview(
    @Req() req: AuthenticatedRequest,
    @Query() query: Record<string, unknown>,
  ) {
    return this.reads.overview(req.user.id, query);
  }

  @Get('stock')
  stock(
    @Req() req: AuthenticatedRequest,
    @Query() query: Record<string, unknown>,
  ) {
    return this.reads.stock(req.user.id, query);
  }

  @Get('stock/:id')
  detail(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.reads.detail(req.user.id, id);
  }

  @Get('movements')
  movements(
    @Req() req: AuthenticatedRequest,
    @Query() query: Record<string, unknown>,
  ) {
    return this.reads.movements(req.user.id, query);
  }

  @Get('map')
  map(
    @Req() req: AuthenticatedRequest,
    @Query() query: Record<string, unknown>,
  ) {
    return this.reads.nearby(req.user.id, query);
  }

  @Get('recommendations')
  recommendations(
    @Req() req: AuthenticatedRequest,
    @Query() query: Record<string, unknown>,
  ) {
    return this.reads.recommendations(req.user.id, query);
  }

  @Get('export')
  async export(
    @Req() req: AuthenticatedRequest,
    @Query() query: Record<string, unknown>,
  ) {
    return { csv: await this.reads.export(req.user.id, query) };
  }

  @Put('thresholds')
  threshold(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return this.control.threshold(req.user.id, body);
  }

  @Get('inspections')
  inspections(
    @Req() req: AuthenticatedRequest,
    @Query() query: Record<string, unknown>,
  ) {
    return this.control.inspections(req.user.id, query);
  }

  @Post('inspections')
  count(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return this.control.count(req.user.id, body);
  }

  @Post('inspections/:id/review')
  review(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.control.review(req.user.id, id.toLowerCase(), body);
  }
}
