import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { isUUID } from 'class-validator';
import type { Request } from 'express';
import type { PermissionScope } from '../authorization.service.js';
import { AuthorizationScopeService } from '../scopes/authorization-scope.service.js';

export const SCOPE_RESOURCE_KEY = 'scope_resource';

export type ScopeResource =
  | 'material-request'
  | 'request-item'
  | 'match-result'
  | 'project'
  | 'site'
  | 'warehouse'
  | 'inventory-location';

export const ScopeResourceType = (resource: ScopeResource) =>
  SetMetadata(SCOPE_RESOURCE_KEY, resource);

@Injectable()
export class AuthorizationScopeGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly scopeService: AuthorizationScopeService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const resource = this.reflector.getAllAndOverride<ScopeResource>(
      SCOPE_RESOURCE_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!resource) return true;

    const request = context
      .switchToHttp()
      .getRequest<Request & { authorizationScope?: PermissionScope }>();

    const paramName =
      resource === 'request-item'
        ? 'requestItemId'
        : resource === 'inventory-location'
          ? 'locationId'
          : 'id';

    const id = request.params[paramName];

    if (typeof id !== 'string' || !isUUID(id)) {
      throw new BadRequestException('A valid resource UUID is required');
    }

    request.authorizationScope = await this.resolve(resource, id);

    return true;
  }

  private async resolve(
    resource: ScopeResource,
    id: string,
  ): Promise<PermissionScope> {
    switch (resource) {
      case 'project': {
        const project = await this.scopeService.resolveProject(id);
        return { companyId: project.companyId, projectId: project.id };
      }

      case 'site': {
        const site = await this.scopeService.resolveSite(id);
        return {
          companyId: site.project.companyId,
          projectId: site.projectId,
          siteId: site.id,
        };
      }

      case 'warehouse': {
        const warehouse = await this.scopeService.resolveWarehouse(id);
        return {
          companyId: warehouse.companyId,
          projectId: warehouse.projectId ?? undefined,
        };
      }

      case 'material-request':
        return this.scopeService.resolveMaterialRequest(id);

      case 'request-item':
        return this.scopeService.resolveRequestItem(id);

      case 'match-result':
        return this.scopeService.resolveMatchResult(id);

      case 'inventory-location':
        return this.scopeService.resolveInventoryLocation(id);
    }
  }
}