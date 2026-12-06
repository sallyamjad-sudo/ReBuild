import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { DamageEvidenceStore } from './damage-evidence.js';
import { DamageReadService } from './damage-read.service.js';
import { DamageWasteController } from './damage-waste.controller.js';
import { DamageWasteService } from './damage-waste.service.js';

@Module({
  imports: [AuthModule, NotificationsModule],
  controllers: [DamageWasteController],
  providers: [DamageWasteService, DamageReadService, DamageEvidenceStore],
})
export class DamageWasteModule {}
