import { membershipFixture } from './membership-fixture.js';
import { AuthorizationService } from '../src/auth/authorization.service.js';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import request from 'supertest';

import { PrismaService } from '../src/prisma/prisma.service.js';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard.js';
import { AuthorizationScopeGuard } from '../src/auth/guards/authorization-scope.guard.js';
import { PermissionsGuard } from '../src/auth/guards/permissions.guard.js';
import { SurplusShortageController } from '../src/surplus-shortage-demand/surplus-shortage.controller.js';
import { SurplusShortageService } from '../src/surplus-shortage-demand/surplus-shortage.service.js';

describe('Surplus Shortage Permissions (e2e)', () => {
  let app: INestApplication;
  let jwtService: JwtService;

  const userId = '550e8400-e29b-41d4-a716-446655440010';
  const locationId = '550e8400-e29b-41d4-a716-446655440001';

  const companyId = 'company-1';
  const projectId = 'project-1';

  const validBody = {
    materialId: '550e8400-e29b-41d4-a716-446655440000',
    safetyStock: '10.500',
    planningHorizonDays: 14,
    assessmentDate: '2026-12-03T00:00:00.000Z',
  };

  const findUser = vi.fn();
  const findMembership = vi.fn();
  const createAssessment = vi.fn();

  let requestedProjectId = projectId;

  function membership(
    permissionCodes: string[],
    assignmentProjectId = projectId,
  ) {
    return {
      status: 'ACTIVE',
      company: {
        status: 'ACTIVE',
      },
      roleAssignments: [
        {
          isActive: true,
          expiresAt: null,
          scopeType: 'PROJECT',
          projectId: assignmentProjectId,
          siteId: null,
          role: {
            isActive: true,
            companyId,
            rolePermissions: permissionCodes.map((code) => ({
              permission: {
                code,
                isActive: true,
              },
            })),
          },
        },
      ],
    };
  }

  beforeEach(async () => {
    requestedProjectId = projectId;

    findUser.mockReset();
    findMembership.mockReset();
    createAssessment.mockReset();

    findUser.mockResolvedValue({
      id: userId,
      email: 'test@example.com',
      status: 'ACTIVE',
    });

    findMembership.mockResolvedValue(
      membership(['surplus_shortage.create']),
    );

    createAssessment.mockResolvedValue({
      id: 'assessment-1',
    });

    const moduleRef = await Test.createTestingModule({
      imports: [
        JwtModule.register({
          secret: 'test-only-permissions-secret',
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
            companyMember: membershipFixture(findMembership),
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
        AuthorizationService,
        PermissionsGuard,
      ],
    })
      .overrideGuard(AuthorizationScopeGuard)
      .useValue({
        canActivate: (context: any) => {
          const req = context.switchToHttp().getRequest();

          req.authorizationScope = {
            companyId,
            projectId: requestedProjectId,
          };

          return true;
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

  async function sendRequest() {
    const token = await jwtService.signAsync({
      sub: userId,
    });

    return request(app.getHttpServer())
      .post(
        `/surplus-shortage/locations/${locationId}/assessments`,
      )
      .set('Authorization', `Bearer ${token}`)
      .send(validBody);
  }

  it('returns 201 when the project permission exists', async () => {
    await sendRequest().then((response) => {
      expect(response.status).toBe(201);
      expect(response.body).toEqual({
        id: 'assessment-1',
      });
    });

    expect(createAssessment).toHaveBeenCalledOnce();

    expect(findMembership).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ companyId, userId }),
      }),
    );
  });

  it('returns 403 when the permission is missing', async () => {
    findMembership.mockResolvedValue(
      membership(['surplus_shortage.read']),
    );

    const response = await sendRequest();

    expect(response.status).toBe(403);
    expect(createAssessment).not.toHaveBeenCalled();
  });

  it('returns 403 for a different project', async () => {
    requestedProjectId = 'project-2';

    const response = await sendRequest();

    expect(response.status).toBe(403);
    expect(createAssessment).not.toHaveBeenCalled();
  });

  it('returns 403 for an inactive membership', async () => {
    findMembership.mockResolvedValue({
      ...membership(['surplus_shortage.create']),
      status: 'INACTIVE',
    });

    const response = await sendRequest();

    expect(response.status).toBe(403);
    expect(createAssessment).not.toHaveBeenCalled();
  });

  it('returns 403 when there is no company membership', async () => {
    findMembership.mockResolvedValue(null);

    const response = await sendRequest();

    expect(response.status).toBe(403);
    expect(createAssessment).not.toHaveBeenCalled();
  });
});
