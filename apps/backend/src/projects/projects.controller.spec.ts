import type { ProjectGeocodingService } from './project-geocoding.service.js';
import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedRequest } from '../auth/authenticated-request.js';
import type { ProjectTeamService } from './project-team.service.js';
import { ProjectsController } from './projects.controller.js';
import type { ProjectsService } from './projects.service.js';

describe('ProjectsController', () => {
  it('uses a dedicated archive route with the authenticated actor', async () => {
    const transition = vi.fn();
    const controller = new ProjectsController(
      { transition } as unknown as ProjectsService,
      {} as ProjectTeamService,
      {} as ProjectGeocodingService,
    );
    const req = { user: { id: 'actor' } } as AuthenticatedRequest;
    await controller.archive(req, 'project', { reason: 'Closeout' });
    expect(transition).toHaveBeenCalledWith(
      'actor',
      'project',
      { reason: 'Closeout' },
      true,
    );
  });
});
