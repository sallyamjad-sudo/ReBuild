import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { AuthenticatedRequest } from '../auth/authenticated-request.js';
import { uploadLimit } from './damage-evidence.js';
import { DamageReadService } from './damage-read.service.js';
import { DamageWasteService } from './damage-waste.service.js';

@Controller('damage-waste')
export class DamageWasteController {
  constructor(
    private readonly damage: DamageWasteService,
    private readonly read: DamageReadService,
  ) {}

  @Get()
  list(@Req() req: AuthenticatedRequest, @Query() query: unknown) {
    return this.read.list(req.user.id, query);
  }

  @Get('stock')
  stock(@Req() req: AuthenticatedRequest, @Query() query: unknown) {
    return this.read.stock(req.user.id, query);
  }

  @Get('reports/:id')
  detail(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.read.detail(req.user.id, id);
  }

  @Post('reports')
  create(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return this.damage.create(req.user.id, body);
  }

  @Post('receipts/:id/report')
  receipt(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.damage.linkReceipt(req.user.id, id);
  }

  @Patch('companies/:id/alerts')
  settings(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.damage.settings(req.user.id, id, body);
  }

  @Post('reports/:id/actions')
  actions(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.damage.act(req.user.id, id, body);
  }

  @Post('reports/:id/evidence')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: uploadLimit,
        files: 1,
        fields: 4,
        parts: 6,
        fieldSize: 4096,
      },
    }),
  )
  upload(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @UploadedFile()
    image?: { buffer: Buffer; originalname: string; mimetype: string },
  ) {
    return this.damage.upload(req.user.id, id, body, image);
  }

  @Get('reports/:id/evidence/:evidenceId')
  async image(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('evidenceId', ParseUUIDPipe) evidenceId: string,
  ) {
    const result = await this.damage.download(req.user.id, id, evidenceId);
    req.res?.setHeader('Cache-Control', 'private, no-store');
    req.res?.setHeader('X-Content-Type-Options', 'nosniff');
    req.res?.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    return new StreamableFile(Buffer.from(result.content), {
      type: result.type,
      disposition: 'inline; filename="evidence.png"',
    });
  }
}
