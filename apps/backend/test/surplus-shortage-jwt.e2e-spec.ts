
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import {
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import request from 'supertest';

import { PrismaService } from '../src/prisma/prisma.service.js';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard.js';
import { AuthorizationScopeGuard } from '../src/auth/guards/authorization-scope.guard.js';
import { PermissionsGuard } from '../src/auth/guards/permissions.guard.js';
import { SurplusShortageController } from '../src/surplus-shortage-demand/surplus-shortage.controller.js';
import { SurplusShortageService } from '../src/surplus-shortage-demand/surplus-shortage.service.js';

describe('Surplus Shortage JWT Security (e2e)', () => {
  let app: INestApplication;
  let jwtService: JwtService;

  const userId = '550e8400-e29b-41d4-a716-446655440010';
  const locationId = '550e8400-e29b-41d4-a716-446655440001';

  const validBody = {
    materialId: '550e8400-e29b-41d4-a716-446655440000',
    safetyStock: '10.500',
    planningHorizonDays: 14,
    assessmentDate: '2026-12-03T00:00:00.000Z',
  };

  const findUser = vi.fn();
  const createAssessment = vi.fn();

  beforeEach(async () => {
    findUser.mockReset();
    createAssessment.mockReset();

    findUser.mockResolvedValue({
      id: userId,
      email: 'test@example.com',
      status: 'ACTIVE',
    });

    createAssessment.mockResolvedValue({
      id: 'assessment-1',
    });

    const moduleRef = await Test.createTestingModule({
      imports: [
        JwtModule.register({
          secret: 'test-only-surplus-shortage-jwt-secret',
          signOptions: {
            expiresIn: '15m',
          },
        }),
      ],
      controllers: [SurplusShortageController],
      providers: [
        {
          provide: PrismaService,
          useValue: {
            user: {
              findUnique: findUser,
            },
          },
        },
        {
          provide: SurplusShortageService,
          useValue: {
            createAssessment,
          },
        },
        {
          provide: APP_GUARD,
          useClass: JwtAuthGuard,
        },
      ],
    })
      .overrideGuard(AuthorizationScopeGuard)
      .useValue({
        canActivate: (context: any) => {
          const req = context.switchToHttp().getRequest();

          if (!req.user?.id) {
            throw new UnauthorizedException();
          }

          req.authorizationScope = {
            companyId: 'verified-company',
            projectId: 'verified-project',
          };

          return true;
        },
      })
      .overrideGuard(PermissionsGuard)
      .useValue({
        canActivate: (context: any) => {
          const req = context.switchToHttp().getRequest();

          return Boolean(
            req.user?.id &&
            req.authorizationScope?.companyId,
          );
        },
      })
      .compile();

    jwtService = moduleRef.get(JwtService);

    app = moduleRef.createNestApplication();

    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );

    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('rejects requests without a JWT token', async () => {
    await request(app.getHttpServer())
      .post(`/surplus-shortage/locations/${locationId}/assessments`)
      .send(validBody)
      .expect(401);

    expect(createAssessment).not.toHaveBeenCalled();
  });

  it('rejects an invalid JWT token', async () => {
    await request(app.getHttpServer())
      .post(`/surplus-shortage/locations/${locationId}/assessments`)
      .set('Authorization', 'Bearer invalid-token')
      .send(validBody)
      .expect(401);

    expect(createAssessment).not.toHaveBeenCalled();
  });

  it('rejects a token belonging to an inactive user', async () => {
    findUser.mockResolvedValue({
      id: userId,
      email: 'test@example.com',
      status: 'INACTIVE',
    });

    const token = await jwtService.signAsync({
      sub: userId,
    });

    await request(app.getHttpServer())
      .post(`/surplus-shortage/locations/${locationId}/assessments`)
      .set('Authorization', `Bearer ${token}`)
      .send(validBody)
      .expect(401);

    expect(createAssessment).not.toHaveBeenCalled();
  });

  it('accepts a valid JWT for an active user', async () => {
    const token = await jwtService.signAsync({
      sub: userId,
    });

    await request(app.getHttpServer())
      .post(`/surplus-shortage/locations/${locationId}/assessments`)
      .set('Authorization', `Bearer ${token}`)
      .send(validBody)
      .expect(201)
      .expect({ id: 'assessment-1' });

    expect(findUser).toHaveBeenCalledWith({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        status: true,
      },
    });

    expect(createAssessment).toHaveBeenCalledOnce();
    expect(createAssessment.mock.calls[0][0].companyId)
      .toBe('verified-company');
  });
});
