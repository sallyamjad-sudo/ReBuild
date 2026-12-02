
import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';

import { ProjectAllocationsController } from './project-allocations.controller.js';
import { ProjectAllocationsService } from './project-allocations.service.js';

@Module({
  imports: [AuthModule],
  controllers: [ProjectAllocationsController],
  providers: [ProjectAllocationsService],
})
export class ProjectAllocationsModule {}
