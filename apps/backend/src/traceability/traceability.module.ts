import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { TransferLogisticsModule } from '../transfer-logistics/transfer-logistics.module.js';
import { TraceabilityCodesService } from './traceability-codes.service.js';
import { TraceabilityHistoryService } from './traceability-history.service.js';
import { TraceabilityPassportService } from './traceability-passport.service.js';
import { TraceabilityScanService } from './traceability-scan.service.js';
import { TraceabilityController } from './traceability.controller.js';

@Module({
  imports: [AuthModule, NotificationsModule, TransferLogisticsModule],
  controllers: [TraceabilityController],
  providers: [
    TraceabilityCodesService,
    TraceabilityHistoryService,
    TraceabilityPassportService,
    TraceabilityScanService,
  ],
})
export class TraceabilityModule {}
