import { ProjectsModule } from '../projects/projects.module.js';

import { Module } from '@nestjs/common';

import { InventoryLocationsController } from './inventory-locations.controller.js';
import { InventoryLocationsService } from './inventory-locations.service.js';
import { AuthModule } from '../auth/auth.module.js';

@Module({
  imports: [AuthModule, ProjectsModule],
  controllers: [InventoryLocationsController],
  providers: [InventoryLocationsService],
})
export class InventoryLocationsModule {}
