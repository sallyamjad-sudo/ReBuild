import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { StockMovementsModule } from '../stock-movements/stock-movements.module.js';
import { ApprovalsController } from './approvals.controller.js';
import { ApprovalsService } from './approvals.service.js';
import { WorkflowsService } from './workflows.service.js';
import { NotificationsModule } from '../notifications/notifications.module.js';

@Module({
  imports: [AuthModule, InventoryModule, StockMovementsModule, NotificationsModule],
  controllers: [ApprovalsController],
  providers: [ApprovalsService, WorkflowsService],
})
export class ApprovalsModule {}
