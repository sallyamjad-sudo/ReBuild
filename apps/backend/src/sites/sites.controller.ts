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
  UseGuards,
} from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/authenticated-request.js';
import {
  AuthorizationScopeGuard,
  ScopeResourceType,
} from '../auth/guards/authorization-scope.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { RequirePermissions } from '../auth/permissions/require-permissions.decorator.js';
import { permissions as p } from '../projects/project-permissions.js';
import { SitesService } from './sites.service.js';

@Controller('sites')
@UseGuards(AuthorizationScopeGuard, PermissionsGuard)
export class SitesController {
  constructor(private readonly service: SitesService) {}

  @Get()
  list(@Req() req: AuthenticatedRequest, @Query() query: unknown) {
    return this.service.findAll(req.user.id, query);
  }

  @Post()
  create(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return this.service.create(req.user.id, body);
  }

  @Get(':id')
  @ScopeResourceType('site')
  @RequirePermissions(p.sitesRead)
  detail(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.findOne(req.user.id, id);
  }

  @Patch(':id')
  @ScopeResourceType('site')
  @RequirePermissions(p.sitesManage)
  update(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.service.update(req.user.id, id, body);
  }
}
