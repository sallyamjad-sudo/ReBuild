import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  StreamableFile,
} from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/authenticated-request.js';
import { TraceabilityCodesService } from './traceability-codes.service.js';
import { TraceabilityHistoryService } from './traceability-history.service.js';
import { TraceabilityPassportService } from './traceability-passport.service.js';
import { TraceabilityScanService } from './traceability-scan.service.js';

@Controller('traceability')
export class TraceabilityController {
  constructor(
    private readonly codes: TraceabilityCodesService,
    private readonly scanning: TraceabilityScanService,
    private readonly history: TraceabilityHistoryService,
    private readonly passports: TraceabilityPassportService,
  ) {}

  @Get('targets')
  targets(@Req() req: AuthenticatedRequest, @Query() query: unknown) {
    return this.codes.targets(req.user.id, query);
  }

  @Get('codes')
  list(@Req() req: AuthenticatedRequest, @Query() query: unknown) {
    return this.codes.list(req.user.id, query);
  }

  @Post('codes')
  generate(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return this.codes.generate(req.user.id, body);
  }

  @Get('codes/:id')
  detail(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.codes.detail(req.user.id, id);
  }

  @Post('codes/:id/revoke')
  revoke(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.codes.change(req.user.id, id, body, false);
  }

  @Post('codes/:id/replace')
  replace(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.codes.change(req.user.id, id, body, true);
  }

  @Get('codes/:id/label')
  async label(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('combined') combined?: string,
    @Query('symbol') symbol?: string,
  ) {
    const png = symbol === 'true';
    const content = await this.codes.label(
      req.user.id,
      id,
      combined === 'true',
      png,
    );
    req.res?.setHeader('Cache-Control', 'private, no-store');
    req.res?.setHeader('X-Content-Type-Options', 'nosniff');
    req.res?.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; img-src data:; sandbox",
    );
    return new StreamableFile(content, {
      type: png ? 'image/png' : 'image/svg+xml',
      disposition: png
        ? 'attachment; filename="rebuild-symbol.png"'
        : 'attachment; filename="rebuild-label.svg"',
    });
  }

  @Post('scans')
  scan(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return this.scanning.scan(req.user.id, body);
  }

  @Get('scans')
  scans(@Req() req: AuthenticatedRequest, @Query() query: unknown) {
    return this.history.history(req.user.id, query);
  }

  @Get('passports/:kind/:id')
  passport(
    @Req() req: AuthenticatedRequest,
    @Param('kind') kind: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: unknown,
  ) {
    return this.passports.read(req.user.id, kind, id, query);
  }

  @Get('dashboard')
  dashboard(@Req() req: AuthenticatedRequest, @Query() query: unknown) {
    return this.history.dashboard(req.user.id, query);
  }
}
