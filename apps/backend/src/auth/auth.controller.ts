
import {
  Body,
  Controller,
  Get,
  Post,
  Req,
} from '@nestjs/common';

import type { Request } from 'express';

import { AuthService } from './auth.service.js';
import { AuthorizationService } from './authorization.service.js';
import { workspacePermissions, visibleWorkspaces } from './workspace-access.js';
import { LoginDto } from './dto/login.dto.js';
import { Public } from './permissions/public.decorator.js';

type AuthenticatedRequest = Request & {
  user: {
    id: string;
    email: string;
  };
};

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly authorization: AuthorizationService,
  ) {}

  @Public()
  @Post('login')
  login(@Body() dto: LoginDto) {
    return this.authService.login(dto);
  }

  @Get('me')
  getProfile(
    @Req() request: AuthenticatedRequest,
  ) {
    return request.user;
  }

  @Get('workspaces')
  async workspaces(@Req() request: AuthenticatedRequest) {
    const grants = await this.authorization.grants(request.user.id, workspacePermissions);
    return {
      workspaces: visibleWorkspaces(grants),
      grants: grants.map(({ code, companyId, projectId, siteId, expiresAt }) =>
        ({ code, companyId, projectId, siteId, expiresAt })),
    };
  }
}
