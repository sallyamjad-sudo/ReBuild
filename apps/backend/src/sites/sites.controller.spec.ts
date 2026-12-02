import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedRequest } from '../auth/authenticated-request.js';
import { SitesController } from './sites.controller.js';
import type { SitesService } from './sites.service.js';

describe('SitesController', () => {
  it('uses the authenticated actor when creating a resource', async () => {
    const create = vi.fn();
    const controller = new SitesController({
      create,
    } as unknown as SitesService);
    const body = { name: 'Main', actorUserId: 'untrusted' };
    await controller.create(
      { user: { id: 'actor' } } as AuthenticatedRequest,
      body,
    );
    expect(create).toHaveBeenCalledWith('actor', body);
  });
});
