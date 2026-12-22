import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { ProjectAnalyticsController } from './project-analytics.controller.js';
import { ProjectAnalyticsService } from './project-analytics.service.js';

@Module({
  imports: [AuthModule, PrismaModule],
  controllers: [ProjectAnalyticsController],
  providers: [ProjectAnalyticsService],
})
export class ProjectAnalyticsModule {}
