import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { TransferPurchaseOptimizationModule } from '../transfer-purchase-optimization/transfer-purchase-optimization.module.js';
import { WhatIfSimulationController } from './what-if-simulation.controller.js';

@Module({
  imports: [AuthModule, TransferPurchaseOptimizationModule],
  controllers: [WhatIfSimulationController],
})
export class WhatIfSimulationModule {}
