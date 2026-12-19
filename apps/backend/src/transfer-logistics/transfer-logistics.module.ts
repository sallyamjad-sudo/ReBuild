import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import {
  TransferRouteProvider,
  TransferSourcePlanner,
} from './logistics-planner.js';
import { TransferLogisticsController } from './transfer-logistics.controller.js';
import { TransferLogisticsService } from './transfer-logistics.service.js';

@Module({
  imports: [AuthModule, NotificationsModule],
  controllers: [TransferLogisticsController],
  exports: [TransferLogisticsService],
  providers: [
    TransferLogisticsService,
    TransferRouteProvider,
    TransferSourcePlanner,
  ],
})
export class TransferLogisticsModule {}
