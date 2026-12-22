import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { InventoryController } from './inventory.controller.js';
import { InventoryControlService } from './inventory-control.service.js';
import { InventoryReadService } from './inventory-read.service.js';

@Module({
  imports: [AuthModule],
  controllers: [InventoryController],
  providers: [InventoryControlService, InventoryReadService],
  exports: [InventoryControlService],
})
export class InventoryModule {}
