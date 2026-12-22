import { ProjectGeocodingService } from './project-geocoding.service.js';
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
  UseGuards,
} from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/authenticated-request.js';
import {
  AuthorizationScopeGuard,
  ScopeResourceType,
} from '../auth/guards/authorization-scope.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { RequirePermissions } from '../auth/permissions/require-permissions.decorator.js';
import { permissions as p } from './project-permissions.js';
import { ProjectTeamService } from './project-team.service.js';
import { ProjectsService } from './projects.service.js';

@Controller('projects')
@UseGuards(AuthorizationScopeGuard, PermissionsGuard)
export class ProjectsController {
  constructor(
    private readonly projects: ProjectsService,
    private readonly team: ProjectTeamService,
    private readonly geocoding: ProjectGeocodingService,
  ) {}

  @Get()
  list(@Req() req: AuthenticatedRequest, @Query() query: unknown) {
    return this.projects.findAll(req.user.id, query);
  }

  @Get('companies')
  companies(@Req() req: AuthenticatedRequest) {
    return this.projects.companies(req.user.id);
  }

  @Post('geocode')
  geocode(@Req() req: AuthenticatedRequest, @Body('address') address: unknown) {
    return this.geocoding.search(req.user.id, address);
  }

  @Get('compare')
  compare(@Req() req: AuthenticatedRequest, @Query('ids') ids: unknown) {
    return this.projects.compare(req.user.id, ids);
  }

  @Post()
  create(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return this.projects.create(req.user.id, body);
  }

  @Get(':id')
  @ScopeResourceType('project')
  @RequirePermissions(p.read)
  detail(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.projects.findOne(req.user.id, id);
  }

  @Patch(':id')
  @ScopeResourceType('project')
  @RequirePermissions(p.update)
  update(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.projects.update(req.user.id, id, body);
  }

  @Post(':id/transitions')
  @ScopeResourceType('project')
  @RequirePermissions(p.transition)
  transition(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.projects.transition(req.user.id, id, body);
  }

  @Post(':id/archive')
  @ScopeResourceType('project')
  @RequirePermissions(p.archive)
  archive(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.projects.transition(req.user.id, id, body ?? {}, true);
  }

  @Get(':id/closure')
  @ScopeResourceType('project')
  @RequirePermissions(p.closure)
  closure(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.projects.readiness(req.user.id, id);
  }

  @Get(':id/activity')
  @ScopeResourceType('project')
  @RequirePermissions(p.activity)
  activity(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: unknown,
  ) {
    return this.projects.activity(req.user.id, id, query);
  }

  @Get(':id/team')
  @ScopeResourceType('project')
  @RequirePermissions(p.teamRead)
  listTeam(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: unknown,
  ) {
    return this.team.list(req.user.id, id, query);
  }

  @Get(':id/team/options')
  @ScopeResourceType('project')
  @RequirePermissions(p.teamManage)
  teamOptions(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: unknown,
  ) {
    return this.team.options(req.user.id, id, query);
  }

  @Post(':id/team')
  @ScopeResourceType('project')
  @RequirePermissions(p.teamManage)
  assign(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.team.assign(req.user.id, id, body);
  }

  @Delete(':id/team/:assignmentId')
  @ScopeResourceType('project')
  @RequirePermissions(p.teamManage)
  revoke(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string,
  ) {
    return this.team.revoke(req.user.id, id, assignmentId);
  }
}
