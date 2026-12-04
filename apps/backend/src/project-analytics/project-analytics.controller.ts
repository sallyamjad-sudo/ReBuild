import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { IsISO8601, IsUUID, Matches, ValidateIf } from 'class-validator';
import { ProjectAnalyticsService } from './project-analytics.service.js';

export class AnalyticsQuery {
  @ValidateIf((_, value) => value !== undefined)
  @IsUUID()
  materialId?: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsISO8601({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from?: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsISO8601({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to?: string;
}

type Authenticated = Request & { user: { id: string } };

@Controller('projects/:projectId/analytics')
export class ProjectAnalyticsController {
  constructor(private readonly analytics: ProjectAnalyticsService) {}

  @Get('overview')
  overview(
    @Param('projectId', ParseUUIDPipe) id: string,
    @Req() req: Authenticated,
    @Query() query: AnalyticsQuery,
  ) {
    return this.analytics.overview(req.user.id, id, query);
  }

  @Get('materials')
  materials(
    @Param('projectId', ParseUUIDPipe) id: string,
    @Req() req: Authenticated,
    @Query() query: AnalyticsQuery,
  ) {
    return this.analytics.materials(req.user.id, id, query);
  }

  @Get('sustainability')
  sustainability(
    @Param('projectId', ParseUUIDPipe) id: string,
    @Req() req: Authenticated,
    @Query() query: AnalyticsQuery,
  ) {
    return this.analytics.sustainability(req.user.id, id, query);
  }
}
