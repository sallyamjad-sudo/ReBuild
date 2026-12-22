import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { OsrmRoutingProvider, RoutingProvider } from './routing.provider.js';
import { TransferPurchaseOptimizationController } from './transfer-purchase-optimization.controller.js';
import { TransferPurchaseOptimizationService } from './transfer-purchase-optimization.service.js';

@Module({
  imports: [AuthModule],
  exports: [TransferPurchaseOptimizationService],
  controllers: [TransferPurchaseOptimizationController],
  providers: [
    TransferPurchaseOptimizationService,
    { provide: RoutingProvider, useClass: OsrmRoutingProvider },
  ],
})
export class TransferPurchaseOptimizationModule {}
