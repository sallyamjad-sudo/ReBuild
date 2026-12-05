import { BadRequestException } from '@nestjs/common';
import type { Position, Route } from './logistics-planner.js';

export function parsePosition(latitude: unknown, longitude: unknown): Position {
  if (
    typeof latitude !== 'number' ||
    typeof longitude !== 'number' ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    Math.abs(latitude) > 90 ||
    Math.abs(longitude) > 180
  )
    throw new BadRequestException(
      'Enter valid latitude and longitude in decimal degrees',
    );
  return { latitude, longitude };
}

const radians = Math.PI / 180;
const longitudeDelta = (value: number) => ((value + 540) % 360) - 180;
export function distanceMeters(a: Position, b: Position) {
  const lat = (b.latitude - a.latitude) * radians;
  const lon = longitudeDelta(b.longitude - a.longitude) * radians;
  const h =
    Math.sin(lat / 2) ** 2 +
    Math.cos(a.latitude * radians) *
      Math.cos(b.latitude * radians) *
      Math.sin(lon / 2) ** 2;
  return 12_742_017.6 * Math.asin(Math.sqrt(Math.max(0, Math.min(1, h))));
}

function segments(path: Position[]) {
  return path.slice(1).map((to, i) => ({
    from: path[i],
    to,
    length: distanceMeters(path[i], to),
  }));
}

export function pointAlong(path: Position[], progress: number) {
  const legs = segments(path);
  let remaining = legs.reduce((sum, leg) => sum + leg.length, 0) * progress;
  for (const { from, to, length } of legs) {
    if (remaining <= length && length > 0) {
      const part = remaining / length;
      return {
        latitude: from.latitude + part * (to.latitude - from.latitude),
        longitude: longitudeDelta(
          from.longitude + part * longitudeDelta(to.longitude - from.longitude),
        ),
      };
    }
    remaining -= length;
  }
  return path.at(-1) ?? null;
}

export function routeProjection(
  route: Route,
  fix: Position,
  accuracy?: number | null,
) {
  if (
    accuracy != null &&
    (!Number.isFinite(accuracy) || accuracy <= 0 || accuracy > 75)
  )
    return { state: 'LOW_ACCURACY' as const, progress: null };
  let shortest = Infinity;
  let covered = 0;
  let measured = 0;
  for (const { from, to, length } of segments(route.path)) {
    const cos = Math.cos(fix.latitude * radians);
    const dx = longitudeDelta(to.longitude - from.longitude) * cos;
    const dy = to.latitude - from.latitude;
    const denominator = dx * dx + dy * dy;
    if (!denominator) continue;
    const x = longitudeDelta(fix.longitude - from.longitude) * cos;
    const y = fix.latitude - from.latitude;
    const part = Math.max(0, Math.min(1, (x * dx + y * dy) / denominator));
    const projected = {
      latitude: from.latitude + part * dy,
      longitude: longitudeDelta(
        from.longitude + part * longitudeDelta(to.longitude - from.longitude),
      ),
    };
    const offset = distanceMeters(fix, projected);
    if (offset < shortest) {
      shortest = offset;
      measured = covered + length * part;
    }
    covered += length;
  }
  if (covered === 0)
    return { state: 'ROUTE_UNAVAILABLE' as const, progress: null };
  // Allow for road geometry simplification and the device's stated uncertainty.
  const threshold = 100 + (accuracy ?? 0);
  return shortest <= threshold
    ? { state: 'ON_ROUTE' as const, progress: measured / covered }
    : { state: 'OFF_ROUTE' as const, progress: null };
}

export function parseGps(input: Record<string, unknown>, now: Date) {
  const position = parsePosition(input.latitude, input.longitude);
  const accuracyMeters = input.accuracyMeters;
  const timestamp = input.observedAt;
  const observedAt =
    typeof timestamp === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(timestamp)
      ? new Date(timestamp)
      : null;
  if (
    typeof accuracyMeters !== 'number' ||
    !Number.isFinite(accuracyMeters) ||
    accuracyMeters <= 0 ||
    accuracyMeters > 500 ||
    !observedAt ||
    !Number.isFinite(+observedAt) ||
    +observedAt < +now - 45_000 ||
    +observedAt > +now + 5000
  )
    throw new BadRequestException(
      'Send a current GPS fix with a valid accuracy',
    );
  return { ...position, accuracyMeters, observedAt };
}

export function arrivalRadius() {
  const configured = Number(process.env.TRANSFER_ARRIVAL_RADIUS_M ?? 100);
  return Number.isFinite(configured) && configured >= 30 && configured <= 500
    ? configured
    : 100;
}

export function withinArrival(
  position: Position & { accuracyMeters: number },
  destination: Position | undefined,
  radius = arrivalRadius(),
) {
  return (
    !!destination &&
    position.accuracyMeters <= Math.min(50, radius / 2) &&
    distanceMeters(position, destination) + position.accuracyMeters <= radius
  );
}
