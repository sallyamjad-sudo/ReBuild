import { Module } from '@nestjs/common';
import { MaterialMatchingModule } from '../material-matching/material-matching.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { OsrmRoutingProvider, RoutingProvider } from './routing.provider.js';
import { TransferPurchaseOptimizationController } from './transfer-purchase-optimization.controller.js';
import { TransferPurchaseOptimizationService } from './transfer-purchase-optimization.service.js';
import { FulfillmentConfigurationController } from './fulfillment-configuration.controller.js';
import { FulfillmentConfigurationService } from './fulfillment-configuration.service.js';

@Module({
  imports: [AuthModule, MaterialMatchingModule],
  exports: [TransferPurchaseOptimizationService],
  controllers: [TransferPurchaseOptimizationController, FulfillmentConfigurationController],
  providers: [
    TransferPurchaseOptimizationService,
    FulfillmentConfigurationService,
    { provide: RoutingProvider, useClass: OsrmRoutingProvider },
  ],
})
export class TransferPurchaseOptimizationModule {}
