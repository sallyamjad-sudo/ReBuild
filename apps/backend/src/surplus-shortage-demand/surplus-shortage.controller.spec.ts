
import { describe, expect, it, vi } from 'vitest';
import type { Request } from 'express';

import { SurplusShortageController } from './surplus-shortage.controller.js';
import { SurplusShortageService } from './surplus-shortage.service.js';
import { CreateAssessmentDto } from './create-assessment.dto.js';

describe('SurplusShortageController', () => {
  it('uses the verified company scope when creating an assessment', async () => {
    const assessment = { id: 'assessment-1' };

    const createAssessment = vi.fn().mockResolvedValue(assessment);

    const serviceMock = {
      createAssessment,
    } as unknown as SurplusShortageService;

    const controller = new SurplusShortageController(serviceMock);

    const request = {
      authorizationScope: {
        companyId: 'verified-company',
        projectId: 'project-1',
        siteId: 'site-1',
      },
    } as Request & {
      authorizationScope: {
        companyId: string;
        projectId?: string;
        siteId?: string;
      };
    };

    const body: CreateAssessmentDto = {
      materialId: '550e8400-e29b-41d4-a716-446655440000',
      safetyStock: '10.500',
      planningHorizonDays: 14,
      assessmentDate: '2026-12-03T00:00:00.000Z',
    };

    const result = await controller.createAssessment(
      '550e8400-e29b-41d4-a716-446655440001',
      body,
      request,
    );

    expect(result).toEqual(assessment);

    expect(createAssessment).toHaveBeenCalledWith({
      companyId: 'verified-company',
      locationId: '550e8400-e29b-41d4-a716-446655440001',
      materialId: body.materialId,
      safetyStock: expect.anything(),
      planningHorizonDays: 14,
      assessmentDate: new Date(body.assessmentDate),
    });

    const savedInput = createAssessment.mock.calls[0][0];

    expect(savedInput.safetyStock.toString()).toBe('10.5');
  });
});
