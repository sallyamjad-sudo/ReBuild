
import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { SurplusShortageController } from './surplus-shortage.controller.js';
import { SurplusShortageService } from './surplus-shortage.service.js';

@Module({
  imports: [AuthModule],
  controllers: [SurplusShortageController],
  providers: [SurplusShortageService],
  exports: [SurplusShortageService],
})
export class SurplusShortageModule {}
