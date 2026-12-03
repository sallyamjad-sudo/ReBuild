
import { describe, expect, it, vi } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import {
  AuthorizationScopeGuard,
} from '../auth/guards/authorization-scope.guard.js';
import { AuthorizationScopeService } from '../auth/scopes/authorization-scope.service.js';

describe('Surplus Shortage Authorization Scope', () => {
  function setup(locationId?: string) {
    const resolveInventoryLocation = vi.fn().mockResolvedValue({
      companyId: 'verified-company',
      projectId: 'verified-project',
      siteId: 'verified-site',
    });

    const scopeService = {
      resolveInventoryLocation,
    } as unknown as AuthorizationScopeService;

    const reflector = {
      getAllAndOverride: vi.fn().mockReturnValue('inventory-location'),
    } as unknown as Reflector;

    const guard = new AuthorizationScopeGuard(
      reflector,
      scopeService,
    );

    const request = {
      params: locationId ? { locationId } : {},
      authorizationScope: undefined as
        | {
            companyId: string;
            projectId?: string;
            siteId?: string;
          }
        | undefined,
    };

    const context = {
      getHandler: () => function handler() {},
      getClass: () => class Controller {},
      switchToHttp: () => ({
        getRequest: () => request,
      }),
    } as unknown as ExecutionContext;

    return {
      guard,
      context,
      request,
      resolveInventoryLocation,
    };
  }

  it('resolves scope from the inventory location', async () => {
    const {
      guard,
      context,
      request,
      resolveInventoryLocation,
    } = setup('location-1');

    await expect(guard.canActivate(context)).resolves.toBe(true);

    expect(resolveInventoryLocation).toHaveBeenCalledWith(
      'location-1',
    );

    expect(request.authorizationScope).toEqual({
      companyId: 'verified-company',
      projectId: 'verified-project',
      siteId: 'verified-site',
    });
  });

  it('rejects a request without locationId', async () => {
    const { guard, context, resolveInventoryLocation } = setup();

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      BadRequestException,
    );

    expect(resolveInventoryLocation).not.toHaveBeenCalled();
  });

  it('does not use a client-supplied companyId', async () => {
    const { guard, context, request } = setup('location-2');

    Object.assign(request, {
      body: { companyId: 'untrusted-company' },
    });

    await guard.canActivate(context);

    expect(request.authorizationScope?.companyId).toBe(
      'verified-company',
    );
  });
});
