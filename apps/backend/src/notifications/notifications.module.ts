import {
  Body,
  Controller,
  Delete,
  Get,
  Module,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthModule } from '../auth/auth.module.js';
import { pagination } from '../projects/project-input.js';
import { NotificationsService } from './notifications.service.js';
import { PushTransport, WebPushService } from './web-push.service.js';

type SessionRequest = Request & { user: { id: string } };

@Controller('notifications')
class NotificationsController {
  constructor(
    private readonly notifications: NotificationsService,
    private readonly push: WebPushService,
  ) {}
  @Get()
  list(@Req() req: SessionRequest, @Query() query: Record<string, unknown>) {
    return this.notifications.list(req.user.id, pagination(query).page);
  }
  @Patch('read-all')
  readAll(@Req() req: SessionRequest) {
    return this.notifications.read(req.user.id);
  }
  @Patch(':id/read')
  read(@Req() req: SessionRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.notifications.read(req.user.id, id);
  }
  @Get('push/config')
  config() {
    return this.push.publicKey();
  }
  @Post('push/subscriptions')
  subscribe(@Req() req: SessionRequest, @Body() body: unknown) {
    return this.push.subscribe(req.user.id, body);
  }
  @Delete('push/subscriptions')
  unsubscribe(@Req() req: SessionRequest, @Body() body: unknown) {
    return this.push.unsubscribe(req.user.id, body);
  }
}

@Module({
  imports: [AuthModule],
  controllers: [NotificationsController],
  providers: [NotificationsService, WebPushService, PushTransport],
  exports: [NotificationsService],
})
export class NotificationsModule {}
