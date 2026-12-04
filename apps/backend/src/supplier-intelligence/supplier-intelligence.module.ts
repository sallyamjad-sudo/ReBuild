import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { SupplierIntelligenceController } from './supplier-intelligence.controller.js';
import { SupplierIntelligenceService } from './supplier-intelligence.service.js';

@Module({
  imports: [AuthModule, PrismaModule],
  controllers: [SupplierIntelligenceController],
  providers: [SupplierIntelligenceService],
})
export class SupplierIntelligenceModule {}
