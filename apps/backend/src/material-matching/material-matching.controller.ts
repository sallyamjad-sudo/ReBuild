
import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';

import type { Request } from 'express';

import { MaterialMatchingService } from './material-matching.service.js';
import { MatchConfirmationService } from './match-confirmation.service.js';
import type { MatchingMode } from './matching-scoring.js';

import {
  AuthorizationScopeGuard,
  ScopeResourceType,
} from '../auth/guards/authorization-scope.guard.js';

import { PermissionsGuard } from '../auth/guards/permissions.guard.js';

import { RequirePermissions } from '../auth/permissions/require-permissions.decorator.js';

type AuthenticatedRequest = Request & {
  user: {
    id: string;
    email: string;
  };
};

@Controller('material-matching')
@UseGuards(AuthorizationScopeGuard, PermissionsGuard)
export class MaterialMatchingController {
  constructor(
    private readonly matchingService: MaterialMatchingService,
    private readonly confirmationService: MatchConfirmationService,
  ) {}

  @Get('context')
  context(@Req() request: AuthenticatedRequest) {
    return this.matchingService.workspaceContext(request.user.id);
  }

  @Post('request-items/:requestItemId/run')
  @ScopeResourceType('request-item')
  @RequirePermissions('material_matching.run')
  runMatching(
    @Param('requestItemId', ParseUUIDPipe)
    requestItemId: string,
    @Req() request: AuthenticatedRequest,
    @Body() body?: { mode?: MatchingMode },
  ) {
    return this.matchingService.runMatching(
      requestItemId,
      request.user.id,
      ...(body?.mode === undefined ? [] as const : [body.mode] as const),
    );
  }

  @Post('request-items/:requestItemId/compare')
  @ScopeResourceType('request-item')
  @RequirePermissions('material_matching.run')
  compare(@Param('requestItemId', ParseUUIDPipe) id: string, @Req() request: AuthenticatedRequest) {
    return this.matchingService.compare(id, request.user.id);
  }

  @Get('request-items/:requestItemId/ai-status')
  @ScopeResourceType('request-item')
  @RequirePermissions('material_matching.run')
  aiStatus(@Param('requestItemId', ParseUUIDPipe) id: string, @Req() request: AuthenticatedRequest) {
    return this.matchingService.aiStatus(id, request.user.id);
  }

  @Post('results/:id/confirm')
  @ScopeResourceType('match-result')
  @RequirePermissions('material_matching.confirm')
  confirm(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.confirmationService.confirm(id, {
      confirmedById: request.user.id,
    });
  }

  @Get('request-items/:requestItemId/results')
  @ScopeResourceType('request-item')
  @RequirePermissions('material_matching.read')
  findAll(
    @Param('requestItemId', ParseUUIDPipe)
    requestItemId: string,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.matchingService.findAll(
      requestItemId,
      request.user.id,
    );
  }

  @Get('results/:id')
  @ScopeResourceType('match-result')
  @RequirePermissions('material_matching.read')
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.matchingService.findOne(id, request.user.id);
  }
}
