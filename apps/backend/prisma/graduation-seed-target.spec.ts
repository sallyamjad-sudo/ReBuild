import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  assertGraduationSeedTarget,
  type GraduationDockerIdentity,
} from './graduation-seed-target.js';

const container = 'rebuild-graduation-acceptance-abcdef123456';
const port = '55434';
const testPassword = `test-only-non-operational-${randomBytes(24).toString('hex')}`;
function databaseUrl(role: string, port: string, database: string) {
  const target = new URL(`postgresql://127.0.0.1:${port}/${database}`);
  target.username = role;
  target.password = testPassword;
  return target.toString();
}
const url = databaseUrl(
  'rebuild_graduation_app',
  port,
  'rebuild_graduation_acceptance',
);
const identity: GraduationDockerIdentity = {
  id: 'a'.repeat(64),
  name: container,
  image: 'postgres:17',
  status: 'running',
  ports: `127.0.0.1:${port}->5432/tcp;`,
  mounts: `${container}-data;`,
};
const environment = {
  REBUILD_GRADUATION_ACCEPTANCE: '1',
  REBUILD_GRADUATION_ACCEPTANCE_CONTAINER: container,
  REBUILD_GRADUATION_ACCEPTANCE_PORT: port,
};

describe('graduation seed database safety', () => {
  it('preserves the original demo database allowlist by default', () => {
    expect(() =>
      assertGraduationSeedTarget(
        databaseUrl('rebuild', '55432', 'rebuild_demo'),
        'test',
        {},
      ),
    ).not.toThrow();
    expect(() => assertGraduationSeedTarget(url, 'test', {})).toThrow();
  });

  it('accepts only the explicitly verified isolated acceptance container', () => {
    const inspected: string[] = [];
    expect(
      assertGraduationSeedTarget(url, 'test', environment, (name) => {
        inspected.push(name);
        return identity;
      }).pathname,
    ).toBe('/rebuild_graduation_acceptance');
    expect(inspected).toEqual([container]);
  });

  it.each([
    ['wrong database', url.replace('rebuild_graduation_acceptance', 'rebuild_demo')],
    ['wrong port', url.replace(':55434/', ':55432/')],
    ['wrong role', url.replace('rebuild_graduation_app', 'rebuild')],
    ['remote host', url.replace('127.0.0.1', 'database.internal')],
  ])('rejects %s even when acceptance mode is explicitly enabled', (_name, candidate) => {
    expect(() => assertGraduationSeedTarget(candidate, 'test', environment, () => identity)).toThrow();
  });

  it.each([
    ['wrong image', { ...identity, image: 'postgres:16' }],
    ['stopped container', { ...identity, status: 'exited' }],
    ['non-loopback binding', { ...identity, ports: `0.0.0.0:${port}->5432/tcp;` }],
    ['unexpected volume', { ...identity, mounts: 'shared-data;' }],
  ])('rejects a Docker identity with %s', (_name, changed) => {
    expect(() => assertGraduationSeedTarget(url, 'test', environment, () => changed)).toThrow();
  });

  it('rejects acceptance seeding in production or when Docker identity is unavailable', () => {
    expect(() => assertGraduationSeedTarget(url, 'production', environment, () => identity)).toThrow();
    expect(() => assertGraduationSeedTarget(url, 'test', environment, () => undefined)).toThrow();
  });
});
