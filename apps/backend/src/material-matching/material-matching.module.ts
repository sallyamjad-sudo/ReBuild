
import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';

import { MaterialMatchingController } from './material-matching.controller.js';
import { MaterialMatchingService } from './material-matching.service.js';
import { MatchConfirmationService } from './match-confirmation.service.js';
import { SemanticMatchingProvider } from './semantic-matching.provider.js';

@Module({
  imports: [AuthModule],
  exports: [MatchConfirmationService],
  controllers: [MaterialMatchingController],
  providers: [
    MaterialMatchingService,
    MatchConfirmationService,
    SemanticMatchingProvider,
  ],
})
export class MaterialMatchingModule {}
