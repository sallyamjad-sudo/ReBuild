import { BadRequestException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';

export const coordinateFields = ['latitude', 'longitude'] as const;

export function locationCoordinates(values: Record<string, unknown>) {
  const { latitude, longitude } = values;
  if (latitude === undefined && longitude === undefined) return {};
  if (latitude === null && longitude === null) return { latitude, longitude };
  return {
    latitude: decimal(latitude, 'latitude', 90),
    longitude: decimal(longitude, 'longitude', 180),
  };
}

function decimal(value: unknown, field: string, bound: number) {
  if (
    (typeof value !== 'string' && typeof value !== 'number') ||
    !/^-?\d{1,3}(\.\d{1,6})?$/.test(String(value))
  ) {
    throw new BadRequestException(
      'Provide both coordinates as decimal degrees with up to six decimal places, or clear both',
    );
  }
  const result = new Prisma.Decimal(value);
  if (result.abs().gt(bound))
    throw new BadRequestException(
      `${field} must be between -${bound} and ${bound}`,
    );
  return result;
}
