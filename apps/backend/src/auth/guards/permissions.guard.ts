import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthenticatedRequest } from '../authenticated-request.js';
import {
  AuthorizationService,
  type PermissionScope,
} from '../authorization.service.js';
import { PERMISSIONS_KEY } from '../permissions/require-permissions.decorator.js';

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly authorization: AuthorizationService,
  ) {}

  async canActivate(context: ExecutionContext) {
    const permissions = this.reflector.getAllAndOverride<string[]>(
      PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!permissions?.length) return true;
    const request = context
      .switchToHttp()
      .getRequest<
        AuthenticatedRequest & { authorizationScope?: PermissionScope }
      >();
    if (!request.user?.id)
      throw new UnauthorizedException('Authentication required');
    if (!request.authorizationScope)
      throw new ForbiddenException('Verified authorization scope required');
    await this.authorization.assertPermissions(
      request.user.id,
      permissions,
      request.authorizationScope,
    );
    return true;
  }
}
