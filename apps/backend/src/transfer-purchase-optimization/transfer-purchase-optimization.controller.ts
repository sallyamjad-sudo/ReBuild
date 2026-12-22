import { MatchConfirmationService } from '../material-matching/match-confirmation.service.js';
import type { PermissionScope } from '../auth/authorization.service.js';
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
import { IsDateString, Matches, ValidateIf } from 'class-validator';
import {
  AuthorizationScopeGuard,
  ScopeResourceType,
} from '../auth/guards/authorization-scope.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { RequirePermissions } from '../auth/permissions/require-permissions.decorator.js';
import { TransferPurchaseOptimizationService } from './transfer-purchase-optimization.service.js';

export class CreateOptimizationDto {
  @Matches(/^[A-Z]{3}$/)
  currencyCode!: string;

  @ValidateIf((_dto, value: unknown) => value !== undefined)
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}(?:T.+(?:Z|[+-]\d{2}:\d{2}))?$/)
  deadline?: string;
}

@Controller('material-request-items/:requestItemId/optimization-runs')
@UseGuards(AuthorizationScopeGuard, PermissionsGuard)
@ScopeResourceType('request-item')
export class TransferPurchaseOptimizationController {
  constructor(private readonly service: TransferPurchaseOptimizationService,
    private readonly confirmations: MatchConfirmationService) {}

  @Post(':runId/confirm-transfer')
  @RequirePermissions('optimization.run', 'optimization.read', 'material_matching.confirm')
  async confirmTransfer(@Param('requestItemId', ParseUUIDPipe) requestItemId: string,
    @Param('runId', ParseUUIDPipe) runId: string,
    @Req() request: Request & {user:{id:string};authorizationScope:PermissionScope}) {
    const actor = request.user.id;
    const {matchId, lines} = await this.service.transferProposal(requestItemId,runId,actor,request.authorizationScope);
    // Return reservations to the standard logistics workflow. Never dispatch here.
    return this.confirmations.confirm(matchId,{confirmedById:actor},{requestItemId,lines});
  }

  @Get(':runId')
  @RequirePermissions('optimization.read')
  read(
    @Param('requestItemId', ParseUUIDPipe) requestItemId: string,
    @Param('runId', ParseUUIDPipe) runId: string,
    @Req()
    request: Request & {
      user: { id: string };
      authorizationScope: PermissionScope;
    },
  ) {
    return this.service.read(
      requestItemId,
      runId,
      request.user.id,
      request.authorizationScope,
    );
  }
  @Post()
  @RequirePermissions('optimization.run')
  run(
    @Param('requestItemId', ParseUUIDPipe) requestItemId: string,
    @Body() body: CreateOptimizationDto,
    @Req()
    request: Request & {
      user: { id: string };
      authorizationScope: {
        companyId: string;
        projectId?: string;
        siteId?: string;
      };
    },
  ) {
    return this.service.run(
      requestItemId,
      request.user.id,
      request.authorizationScope,
      body,
    );
  }
}
