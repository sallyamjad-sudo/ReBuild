import { Body, Controller, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ApproveFulfillmentRateDto, CreateFulfillmentRateDto, VerifyFulfillmentLocationDto } from './fulfillment-configuration.dto.js';
import { FulfillmentConfigurationService } from './fulfillment-configuration.service.js';

type AuthenticatedRequest = Request & { user: { id: string } };

@Controller('companies/:companyId')
export class FulfillmentConfigurationController {
  constructor(private readonly configuration: FulfillmentConfigurationService) {}

  @Post('fulfillment-locations/verify')
  verifyLocation(@Param('companyId', ParseUUIDPipe) companyId: string, @Req() req: AuthenticatedRequest, @Body() input: VerifyFulfillmentLocationDto) {
    return this.configuration.verifyLocation(req.user.id, companyId, input);
  }

  @Post('fulfillment-rates')
  createRate(@Param('companyId', ParseUUIDPipe) companyId: string, @Req() req: AuthenticatedRequest, @Body() input: CreateFulfillmentRateDto) {
    return this.configuration.createRate(req.user.id, companyId, input);
  }

  @Post('fulfillment-rates/:id/approve')
  approveRate(@Param('companyId', ParseUUIDPipe) companyId: string, @Param('id', ParseUUIDPipe) rateId: string, @Req() req: AuthenticatedRequest, @Body() input: ApproveFulfillmentRateDto) {
    return this.configuration.approveRate(req.user.id, companyId, rateId, input.reason);
  }
}
