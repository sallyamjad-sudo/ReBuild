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
import { PredictiveAnalyticsService } from './predictive-analytics.service.js';

export class HistoryQuery {
  @ValidateIf((_, value) => value !== undefined)
  @IsUUID()
  materialId?: string;

  @ValidateIf((_, value) => value !== undefined)
  @Matches(/^(?:[4-9]|1\d|2[0-6])$/)
  historyWeeks?: string;
}

export class ForecastQuery extends HistoryQuery {
  @ValidateIf((_, value) => value !== undefined)
  @Matches(/^(?:[1-9]|[1-8]\d|90)$/)
  horizonDays?: string;
}

export class AnomalyQuery extends HistoryQuery {
  @ValidateIf((_, value) => value !== undefined)
  @IsISO8601({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to?: string;
}

type Authenticated = Request & { user: { id: string } };

@Controller('projects/:projectId/predictive-analytics')
export class PredictiveAnalyticsController {
  constructor(private readonly predictive: PredictiveAnalyticsService) {}

  @Get('forecast')
  forecast(
    @Param('projectId', ParseUUIDPipe) id: string,
    @Req() req: Authenticated,
    @Query() input: ForecastQuery,
  ) {
    return this.predictive.forecast(req.user.id, id, input);
  }

  @Get('anomalies')
  anomalies(
    @Param('projectId', ParseUUIDPipe) id: string,
    @Req() req: Authenticated,
    @Query() input: AnomalyQuery,
  ) {
    return this.predictive.anomalies(req.user.id, id, input);
  }
}
