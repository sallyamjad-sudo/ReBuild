import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { MaterialCategoriesController } from './material-categories.controller.js';
import { MaterialCategoriesService } from './material-categories.service.js';

@Module({
  imports: [AuthModule],
  controllers: [MaterialCategoriesController],
  providers: [MaterialCategoriesService]
})
export class MaterialCategoriesModule {}
