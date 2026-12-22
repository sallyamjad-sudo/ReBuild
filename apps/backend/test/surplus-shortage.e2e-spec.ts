
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import {
  ForbiddenException,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import request from 'supertest';

import { SurplusShortageController } from '../src/surplus-shortage-demand/surplus-shortage.controller.js';
import { SurplusShortageService } from '../src/surplus-shortage-demand/surplus-shortage.service.js';
import { AuthorizationScopeGuard } from '../src/auth/guards/authorization-scope.guard.js';
import { PermissionsGuard } from '../src/auth/guards/permissions.guard.js';

describe('Surplus Shortage API (e2e)', () => {
  let app: INestApplication;

  const locationId = '550e8400-e29b-41d4-a716-446655440001';

  const validBody = {
    materialId: '550e8400-e29b-41d4-a716-446655440000',
    safetyStock: '10.500',
    planningHorizonDays: 14,
    assessmentDate: '2026-12-03T00:00:00.000Z',
  };

  const createAssessment = vi.fn();

  let authenticated = false;
  let authorized = false;

  beforeEach(async () => {
    authenticated = false;
    authorized = false;

    createAssessment.mockReset();
    createAssessment.mockResolvedValue({ id: 'assessment-1' });

    const moduleRef = await Test.createTestingModule({
      controllers: [SurplusShortageController],
      providers: [
        {
          provide: SurplusShortageService,
          useValue: { createAssessment },
        },
      ],
    })
      .overrideGuard(AuthorizationScopeGuard)
      .useValue({
        canActivate: (context: any) => {
          if (!authenticated) {
            throw new UnauthorizedException();
          }

          const req = context.switchToHttp().getRequest();

          req.authorizationScope = {
            companyId: 'verified-company',
            projectId: 'verified-project',
            siteId: 'verified-site',
          };

          return true;
        },
      })
      .overrideGuard(PermissionsGuard)
      .useValue({
        canActivate: () => {
          if (!authorized) {
            throw new ForbiddenException();
          }

          return true;
        },
      })
      .compile();

    app = moduleRef.createNestApplication();

    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: {
          enableImplicitConversion: false,
        },
      }),
    );

    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('returns 401 for unauthenticated requests', async () => {
    await request(app.getHttpServer())
      .post(`/surplus-shortage/locations/${locationId}/assessments`)
      .send(validBody)
      .expect(401);

    expect(createAssessment).not.toHaveBeenCalled();
  });

  it('returns 403 without permission', async () => {
    authenticated = true;

    await request(app.getHttpServer())
      .post(`/surplus-shortage/locations/${locationId}/assessments`)
      .send(validBody)
      .expect(403);

    expect(createAssessment).not.toHaveBeenCalled();
  });

  it('returns 400 for invalid input', async () => {
    authenticated = true;
    authorized = true;

    await request(app.getHttpServer())
      .post(`/surplus-shortage/locations/${locationId}/assessments`)
      .send({
        ...validBody,
        safetyStock: '-5',
      })
      .expect(400);

    expect(createAssessment).not.toHaveBeenCalled();
  });

  it('creates an assessment for valid input', async () => {
    authenticated = true;
    authorized = true;

    await request(app.getHttpServer())
      .post(`/surplus-shortage/locations/${locationId}/assessments`)
      .send(validBody)
      .expect(201)
      .expect({ id: 'assessment-1' });

    expect(createAssessment).toHaveBeenCalledOnce();

    const input = createAssessment.mock.calls[0][0];

    expect(input.companyId).toBe('verified-company');
    expect(input.materialId).toBe(validBody.materialId);
    expect(input.safetyStock.toString()).toBe('10.5');
  });
});
