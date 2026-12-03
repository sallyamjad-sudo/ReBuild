import {
  Body,
  Controller,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import type { PermissionScope } from '../auth/authorization.service.js';
import {
  AuthorizationScopeGuard,
  ScopeResourceType,
} from '../auth/guards/authorization-scope.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { RequirePermissions } from '../auth/permissions/require-permissions.decorator.js';
import { TransferPurchaseOptimizationService } from '../transfer-purchase-optimization/transfer-purchase-optimization.service.js';
import { CreateWhatIfSimulationDto } from './what-if-simulation.dto.js';
import { compareRecommendations } from './what-if-comparison.js';

@Controller('material-request-items/:requestItemId/what-if-simulations')
@UseGuards(AuthorizationScopeGuard, PermissionsGuard)
@ScopeResourceType('request-item')
export class WhatIfSimulationController {
  constructor(
    private readonly optimization: TransferPurchaseOptimizationService,
  ) {}

  @Post()
  @RequirePermissions('optimization.run')
  async simulate(
    @Param('requestItemId', ParseUUIDPipe) requestItemId: string,
    @Body() input: CreateWhatIfSimulationDto,
    @Req()
    request: Request & {
      user: { id: string };
      authorizationScope: PermissionScope;
    },
  ) {
    const { baseline, scenarios } = await this.optimization.simulate(
      requestItemId,
      request.user.id,
      request.authorizationScope,
      input,
    );
    return {
      baseline,
      scenarios: scenarios.map((scenario) => ({
        ...scenario,
        comparison: compareRecommendations(baseline, scenario.result),
      })),
    };
  }
}
