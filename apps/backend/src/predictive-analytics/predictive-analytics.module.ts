import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { PredictiveAnalyticsController } from './predictive-analytics.controller.js';
import { PredictiveAnalyticsService } from './predictive-analytics.service.js';

@Module({
  imports: [AuthModule, PrismaModule],
  controllers: [PredictiveAnalyticsController],
  providers: [PredictiveAnalyticsService],
})
export class PredictiveAnalyticsModule {}
