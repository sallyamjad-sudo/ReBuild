import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedRequest } from '../auth/authenticated-request.js';
import { WarehousesController } from './warehouses.controller.js';
import type { WarehousesService } from './warehouses.service.js';

describe('WarehousesController', () => {
  it('uses the authenticated actor when creating a resource', async () => {
    const create = vi.fn();
    const controller = new WarehousesController({
      create,
    } as unknown as WarehousesService);
    const body = { name: 'Main', actorUserId: 'untrusted' };
    await controller.create(
      { user: { id: 'actor' } } as AuthenticatedRequest,
      body,
    );
    expect(create).toHaveBeenCalledWith('actor', body);
  });
});
