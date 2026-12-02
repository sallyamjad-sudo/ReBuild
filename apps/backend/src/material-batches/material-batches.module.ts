import { AuthModule } from '../auth/auth.module.js';
import { Module } from '@nestjs/common';
import { MaterialBatchesController } from './material-batches.controller.js';
import { MaterialBatchesService } from './material-batches.service.js';

@Module({
  imports: [AuthModule],
  controllers: [MaterialBatchesController],
  providers: [MaterialBatchesService],
})
export class MaterialBatchesModule {}
