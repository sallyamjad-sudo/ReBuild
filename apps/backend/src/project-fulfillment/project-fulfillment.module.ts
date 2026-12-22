import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { BoqService } from './boq.service.js';
import { ProcurementService } from './procurement.service.js';
import { ProjectDocumentsService } from './project-documents.service.js';
import { ProjectFulfillmentController } from './project-fulfillment.controller.js';
import { ProjectWorkflowService } from './project-workflow.service.js';

@Module({
  imports: [AuthModule, PrismaModule],
  controllers: [ProjectFulfillmentController],
  providers: [
    ProjectWorkflowService,
    BoqService,
    ProcurementService,
    ProjectDocumentsService,
  ],
})
export class ProjectFulfillmentModule {}
