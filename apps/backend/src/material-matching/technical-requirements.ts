import { BadRequestException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';

export const matchingMaterial = {
  category: { include: { categoryAttributes: { include: { attribute: true }, orderBy: { attributeId: 'asc' } } } },
  materialAttributeValues: { orderBy: { attributeId: 'asc' } },
} satisfies Prisma.MaterialInclude;

export type MatchingMaterial = Prisma.MaterialGetPayload<{ include: typeof matchingMaterial }>;
type Definition = MatchingMaterial['category']['categoryAttributes'][number]['attribute'];
type Value = string | number | boolean;
type Requirement =
  | { attributeId: string; operator: 'eq'; value: Value; unit?: string }
  | { attributeId: string; operator: 'min' | 'max'; value: number; unit?: string }
  | { attributeId: string; operator: 'range'; min: number; max: number; unit?: string }
  | { attributeId: string; operator: 'in'; values: string[] };

type Requirements = {
  version: 1;
  attributes: Requirement[];
  allowAlternatives?: boolean;
  description?: string;
};

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function assertKeys(row: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(row).some((key) => !allowed.includes(key))) invalid('Unknown requirement field');
}

function invalid(message: string): never {
  throw new BadRequestException(message);
}

function normalized(text: string) {
  return text.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

function validValue(definition: Definition, value: unknown): value is Value {
  switch (definition.dataType) {
    case 'NUMBER': return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER;
    case 'BOOLEAN': return typeof value === 'boolean';
    case 'STRING': return typeof value === 'string' && value.length <= 500 && normalized(value).length > 0;
    case 'ENUM': return typeof value === 'string' && definition.enumOptions.includes(value);
  }
}

function equal(definition: Definition, a: Value, b: Value) {
  return definition.dataType === 'STRING'
    ? normalized(String(a)) === normalized(String(b))
    : a === b;
}

function satisfies(definition: Definition, actual: Value, rule: Requirement) {
  switch (rule.operator) {
    case 'eq': return equal(definition, actual, rule.value);
    case 'min': return typeof actual === 'number' && actual >= rule.value;
    case 'max': return typeof actual === 'number' && actual <= rule.value;
    case 'range': return typeof actual === 'number' && actual >= rule.min && actual <= rule.max;
    case 'in': return typeof actual === 'string' && rule.values.includes(actual);
  }
}

function parseRule(raw: unknown, definitions: Map<string, Definition>): Requirement {
  if (!object(raw) || typeof raw.attributeId !== 'string') invalid('Each requirement needs an attributeId');
  const attributeId = raw.attributeId;
  const definition = definitions.get(attributeId);
  if (!definition) invalid('Requirement attribute does not apply to this material category');
  if ((raw.unit ?? null) !== definition.unit && definition.dataType === 'NUMBER') {
    invalid(`Requirement unit must be ${definition.unit ?? 'absent'} for ${definition.code}`);
  }
  if (definition.dataType !== 'NUMBER' && raw.unit !== undefined) invalid('Only numeric requirements accept a unit');
  const unit = definition.dataType === 'NUMBER' && definition.unit ? { unit: definition.unit } : {};

  switch (raw.operator) {
    case 'eq':
      assertKeys(raw, ['attributeId', 'operator', 'value', 'unit']);
      if (!validValue(definition, raw.value)) invalid(`Invalid value for ${definition.code}`);
      return { attributeId, operator: 'eq', value: raw.value, ...unit };
    case 'min':
    case 'max':
      assertKeys(raw, ['attributeId', 'operator', 'value', 'unit']);
      if (definition.dataType !== 'NUMBER' || typeof raw.value !== 'number' || !validValue(definition, raw.value)) {
        invalid(`Invalid numeric bound for ${definition.code}`);
      }
      return { attributeId, operator: raw.operator, value: raw.value, ...unit };
    case 'range':
      assertKeys(raw, ['attributeId', 'operator', 'min', 'max', 'unit']);
      if (definition.dataType !== 'NUMBER' || typeof raw.min !== 'number' || typeof raw.max !== 'number' ||
        !validValue(definition, raw.min) || !validValue(definition, raw.max) || raw.min > raw.max) {
        invalid(`Invalid inclusive range for ${definition.code}`);
      }
      return { attributeId, operator: 'range', min: raw.min, max: raw.max, ...unit };
    case 'in': {
      assertKeys(raw, ['attributeId', 'operator', 'values']);
      const values: unknown[] = Array.isArray(raw.values) ? raw.values : [];
      if (definition.dataType !== 'ENUM' || !values.length || values.length > definition.enumOptions.length ||
        new Set(values).size !== values.length || !values.every((value): value is string =>
          typeof value === 'string' && validValue(definition, value))) invalid(`Invalid enum options for ${definition.code}`);
      return { attributeId, operator: 'in', values: values.slice().sort() };
    }
    default: return invalid(`Invalid requirement operator for ${definition.code}`);
  }
}

function valuesOf(material: MatchingMaterial) {
  return new Map(material.materialAttributeValues.map(({ attributeId, value }) => [attributeId, value]));
}

export function parseRequirements(raw: unknown, material: MatchingMaterial): Requirements | null {
  if (raw === null || raw === undefined) return null;
  if (!object(raw) || raw.version !== 1 || !Array.isArray(raw.attributes) || raw.attributes.length > 100) {
    invalid('technicalRequirements requires version 1 and an attributes array');
  }
  assertKeys(raw, ['version', 'attributes', 'allowAlternatives', 'description']);
  if (raw.allowAlternatives !== undefined && typeof raw.allowAlternatives !== 'boolean') invalid('allowAlternatives must be a boolean');
  if (raw.description !== undefined && (typeof raw.description !== 'string' || !raw.description.trim() || raw.description.length > 500)) {
    invalid('Matching description must contain 1 to 500 characters');
  }
  const definitions = new Map(material.category.categoryAttributes.map((entry) => [entry.attributeId, entry.attribute]));
  const attributes = (raw.attributes as unknown[]).map((entry) => parseRule(entry, definitions))
    .sort((a, b) => a.attributeId.localeCompare(b.attributeId));
  if (new Set(attributes.map((entry) => entry.attributeId)).size !== attributes.length) {
    invalid('Use one condition per attribute. Combine numeric bounds with range.');
  }
  const requirements: Requirements = { version: 1, attributes };
  if (raw.allowAlternatives !== undefined) requirements.allowAlternatives = raw.allowAlternatives;
  if (typeof raw.description === 'string') requirements.description = raw.description.trim();
  return requirements;
}

export function compileRequirements(raw: unknown, requested: MatchingMaterial) {
  const requirements = parseRequirements(raw, requested);
  const definitions = requested.category.categoryAttributes;
  const requestedValues = valuesOf(requested);
  const rules = new Map(requirements?.attributes.map((entry) => [entry.attributeId, entry]));

  for (const { attributeId, attribute, isHardConstraint } of definitions) {
    if (!isHardConstraint) continue;
    const baseline = requestedValues.get(attributeId);
    const rule = rules.get(attributeId);
    if (!validValue(attribute, baseline)) invalid(`Requested material lacks a valid mandatory specification for ${attribute.code}`);
    if (rule && !satisfies(attribute, baseline, rule)) invalid(`Requirement conflicts with the mandatory specification for ${attribute.code}`);
  }

  return {
    requirements,
    evaluate(candidate: MatchingMaterial) {
      const values = valuesOf(candidate);
      const checks = definitions.flatMap(({ attributeId, attribute, isHardConstraint }) => {
        const rule = rules.get(attributeId);
        if (!isHardConstraint && !rule) return [];
        const baseline = requestedValues.get(attributeId);
        const actual = values.get(attributeId);
        const passed = validValue(attribute, actual) &&
          (!isHardConstraint || (validValue(attribute, baseline) && equal(attribute, actual, baseline))) &&
          (!rule || satisfies(attribute, actual, rule));
        return [{ code: attribute.code, name: attribute.name, unit: attribute.unit, mandatory: isHardConstraint,
          baseline: isHardConstraint ? baseline ?? null : null, actual: actual ?? null, requirement: rule ?? null, passed }];
      });
      const soft = checks.filter((check) => !check.mandatory);
      return {
        compatible: candidate.categoryId === requested.categoryId && candidate.baseUnit === requested.baseUnit &&
          checks.every((check) => !check.mandatory || check.passed),
        preference: soft.length ? soft.filter((check) => check.passed).length / soft.length : 1,
        checks,
      };
    },
  };
}

export function semanticText(material: MatchingMaterial) {
  const values = valuesOf(material);
  return [
    material.name, material.code, material.category.name, material.description?.slice(0, 700),
    ...material.category.categoryAttributes.flatMap(({ attribute, attributeId }) => {
      const value = values.get(attributeId);
      return validValue(attribute, value) ? [`${attribute.name}: ${String(value)} ${attribute.unit ?? ''}`.trim()] : [];
    }),
  ].filter(Boolean).join('\n');
}
