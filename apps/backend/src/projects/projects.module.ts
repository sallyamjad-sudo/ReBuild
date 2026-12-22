import { ProjectGeocodingService } from './project-geocoding.service.js';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ProjectClosureService } from './project-closure.service.js';
import { ProjectTeamService } from './project-team.service.js';
import { ProjectsController } from './projects.controller.js';
import { ProjectsService } from './projects.service.js';

@Module({
  imports: [AuthModule],
  controllers: [ProjectsController],
  providers: [
    ProjectsService,
    ProjectClosureService,
    ProjectTeamService,
    ProjectGeocodingService,
  ],
  exports: [ProjectClosureService],
})
export class ProjectsModule {}
