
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

import { AuthorizationScopeGuard, ScopeResourceType } from '../auth/guards/authorization-scope.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { RequirePermissions } from '../auth/permissions/require-permissions.decorator.js';
import { Prisma } from '../generated/prisma/client.js';

import { SurplusShortageService } from './surplus-shortage.service.js';
import { CreateAssessmentDto } from './create-assessment.dto.js';
type ScopedRequest = Request & {
  authorizationScope?: {
    companyId: string;
    projectId?: string;
    siteId?: string;
  };
};

@Controller('surplus-shortage')
export class SurplusShortageController {
  constructor(
    private readonly service: SurplusShortageService,
  ) {}

  @Post('locations/:locationId/assessments')
  @ScopeResourceType('inventory-location')
  @UseGuards(AuthorizationScopeGuard, PermissionsGuard)
  @RequirePermissions('surplus_shortage.create')
  async createAssessment(
    @Param('locationId', ParseUUIDPipe) locationId: string,
    @Body() body: CreateAssessmentDto,
    @Req() request: ScopedRequest,
  ) {
    const companyId = request.authorizationScope!.companyId;

    return this.service.createAssessment({
      companyId,
      locationId,
      materialId: body.materialId,
      safetyStock: new Prisma.Decimal(body.safetyStock),
      planningHorizonDays: body.planningHorizonDays,
      assessmentDate: new Date(body.assessmentDate),
    });
  }
}
