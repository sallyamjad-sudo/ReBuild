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
import type { AuthenticatedRequest } from '../auth/authenticated-request.js';
import { ApprovalsService } from './approvals.service.js';
import { WorkflowsService } from './workflows.service.js';

@Controller('approvals')
export class ApprovalsController {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly workflows: WorkflowsService,
  ) {}

  @Get('context')
  context(@Req() req: AuthenticatedRequest) {
    return this.approvals.context(req.user.id);
  }

  @Get('workflows')
  listWorkflows(
    @Req() req: AuthenticatedRequest,
    @Query() query: Record<string, unknown>,
  ) {
    return this.workflows.list(req.user.id, query);
  }

  @Get('workflows/:id')
  workflow(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.workflows.detail(req.user.id, id.toLowerCase());
  }

  @Post('workflows')
  create(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return this.workflows.save(req.user.id, body);
  }

  @Post('workflows/:id/versions')
  version(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.workflows.save(req.user.id, body, id.toLowerCase());
  }

  @Post('workflows/:id/activate')
  activate(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.workflows.setActive(req.user.id, id.toLowerCase(), true);
  }

  @Post('workflows/:id/deactivate')
  deactivate(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.workflows.setActive(req.user.id, id.toLowerCase(), false);
  }

  @Get('inbox')
  inbox(
    @Req() req: AuthenticatedRequest,
    @Query() query: Record<string, unknown>,
  ) {
    return this.approvals.list(req.user.id, 'inbox', query);
  }

  @Get('my-requests')
  mine(
    @Req() req: AuthenticatedRequest,
    @Query() query: Record<string, unknown>,
  ) {
    return this.approvals.list(req.user.id, 'mine', query);
  }

  @Get('history')
  history(
    @Req() req: AuthenticatedRequest,
    @Query() query: Record<string, unknown>,
  ) {
    return this.approvals.list(req.user.id, 'history', query);
  }

  @Get('requests/:id')
  request(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.approvals.detail(req.user.id, id.toLowerCase());
  }

  @Post('requests/:id/decisions')
  decision(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.approvals.act(req.user.id, id.toLowerCase(), 'decision', body);
  }

  @Post('requests/:id/cancel')
  cancel(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.approvals.act(req.user.id, id.toLowerCase(), 'cancel', body);
  }

  @Post('requests/:id/skip')
  skip(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.approvals.act(req.user.id, id.toLowerCase(), 'skip', body);
  }
}
