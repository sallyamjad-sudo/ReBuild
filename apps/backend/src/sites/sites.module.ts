import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { SitesController } from './sites.controller.js';
import { SitesService } from './sites.service.js';

@Module({
  imports: [AuthModule, ProjectsModule],
  controllers: [SitesController],
  providers: [SitesService],
})
export class SitesModule {}
