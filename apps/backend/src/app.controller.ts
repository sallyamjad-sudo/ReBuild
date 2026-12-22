
import { Controller, Get } from '@nestjs/common';
import { PrismaService } from './prisma/prisma.service.js';
import { SetMetadata } from '@nestjs/common';

@Controller()
export class AppController {
  constructor(private readonly prisma: PrismaService) {}

  @SetMetadata('isPublic', true)
  @Get('health/db')
  async checkDatabase() {
    await this.prisma.$queryRaw`SELECT 1`;

    return {
      status: 'ok',
      database: 'connected',
    };
  }
}
