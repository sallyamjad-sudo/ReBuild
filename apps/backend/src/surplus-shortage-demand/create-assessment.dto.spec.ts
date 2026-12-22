
import { describe, expect, it } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { CreateAssessmentDto } from './create-assessment.dto.js';

describe('CreateAssessmentDto', () => {
  const validInput = {
    materialId: '550e8400-e29b-41d4-a716-446655440000',
    safetyStock: '10.500',
    planningHorizonDays: 14,
    assessmentDate: '2026-12-03T00:00:00.000Z',
  };

  async function validateInput(input: Record<string, unknown>) {
    const dto = plainToInstance(CreateAssessmentDto, input);
    return validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
  }

  it('accepts valid assessment data', async () => {
    const errors = await validateInput(validInput);

    expect(errors).toHaveLength(0);
  });

  it('rejects invalid material ID', async () => {
    const errors = await validateInput({
      ...validInput,
      materialId: 'not-a-uuid',
    });

    expect(errors.length).toBeGreaterThan(0);
  });

  it('rejects negative safety stock', async () => {
    const errors = await validateInput({
      ...validInput,
      safetyStock: '-5',
    });

    expect(errors.length).toBeGreaterThan(0);
  });

  it('rejects safety stock with more than 3 decimal places', async () => {
    const errors = await validateInput({
      ...validInput,
      safetyStock: '10.1234',
    });

    expect(errors.length).toBeGreaterThan(0);
  });

  it('rejects planning horizon greater than 365 days', async () => {
    const errors = await validateInput({
      ...validInput,
      planningHorizonDays: 400,
    });

    expect(errors.length).toBeGreaterThan(0);
  });

  it('rejects a non-integer planning horizon', async () => {
    const errors = await validateInput({
      ...validInput,
      planningHorizonDays: 14.5,
    });

    expect(errors.length).toBeGreaterThan(0);
  });

  it('rejects invalid assessment date', async () => {
    const errors = await validateInput({
      ...validInput,
      assessmentDate: 'not-a-date',
    });

    expect(errors.length).toBeGreaterThan(0);
  });

  it('rejects unexpected fields', async () => {
    const errors = await validateInput({
      ...validInput,
      companyId: 'another-company',
    });

    expect(errors.length).toBeGreaterThan(0);
  });
});
