import { Module } from '@nestjs/common';
import { StockMovementsModule } from '../stock-movements/stock-movements.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { BoqService } from './boq.service.js';
import { ProcurementService } from './procurement.service.js';
import { ProjectDocumentsService } from './project-documents.service.js';
import { ProjectFulfillmentController } from './project-fulfillment.controller.js';
import { ProjectWorkflowService } from './project-workflow.service.js';

@Module({
  imports: [AuthModule, PrismaModule, NotificationsModule, StockMovementsModule],
  controllers: [ProjectFulfillmentController],
  providers: [
    ProjectWorkflowService,
    BoqService,
    ProcurementService,
    ProjectDocumentsService,
  ],
})
export class ProjectFulfillmentModule {}
