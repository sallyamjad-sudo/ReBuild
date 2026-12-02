import { BadRequestException } from '@nestjs/common';
import { isUUID } from 'class-validator';

export function fields(
  value: unknown,
  allowed: readonly string[],
  required = false,
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BadRequestException('Expected an object');
  }
  const keys = Object.keys(value);
  if (keys.some((key) => !allowed.includes(key))) {
    throw new BadRequestException('Unsupported fields');
  }
  if (required && !keys.length)
    throw new BadRequestException('No fields provided');
  return value as Record<string, unknown>;
}

export function uuid(value: unknown, name: string): string {
  if (typeof value !== 'string' || !isUUID(value)) {
    throw new BadRequestException(`${name} must be a valid UUID`);
  }
  return value.toLowerCase();
}

export function requiredText(
  value: unknown,
  name: string,
  limit: number,
): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > limit ||
    value.includes('\0')
  ) {
    throw new BadRequestException(`${name} must contain 1–${limit} characters`);
  }
  return value.trim();
}

export function optionalText(value: unknown, name: string, limit: number) {
  if (value === undefined || value === null) return value;
  if (
    typeof value !== 'string' ||
    value.length > limit ||
    value.includes('\0')
  ) {
    throw new BadRequestException(
      `${name} must contain at most ${limit} characters`,
    );
  }
  return value.trim() || null;
}

export function calendarDate(value: unknown, name: string): Date {
  if (
    typeof value !== 'string' ||
    !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) ||
    value.startsWith('0000')
  ) {
    throw new BadRequestException(`${name} must be a valid YYYY-MM-DD date`);
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value
  ) {
    throw new BadRequestException(`${name} must be a valid YYYY-MM-DD date`);
  }
  return date;
}

export function optionalDate(value: unknown, name: string) {
  return value === undefined || value === null
    ? value
    : calendarDate(value, name);
}

export function dateRange(start?: Date | null, end?: Date | null) {
  if (start && end && end < start)
    throw new BadRequestException('End date cannot precede start date');
}

export function choice<const T extends readonly string[]>(
  value: unknown,
  name: string,
  options: T,
): T[number] {
  if (typeof value !== 'string' || !options.includes(value)) {
    throw new BadRequestException(`Invalid ${name}`);
  }
  return value;
}

function positiveInteger(
  value: unknown,
  name: string,
  max: number,
  fallback: number,
) {
  if (value === undefined) return fallback;
  if (
    typeof value !== 'string' ||
    !/^[1-9][0-9]*$/.test(value) ||
    Number(value) > max
  ) {
    throw new BadRequestException(`Invalid ${name}`);
  }
  return Number(value);
}

export function pagination(query: Record<string, unknown>) {
  const page = positiveInteger(query.page, 'page', 10_000, 1);
  const pageSize = positiveInteger(query.pageSize, 'pageSize', 100, 20);
  return { page, pageSize, skip: (page - 1) * pageSize };
}
