import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  requireQaDatabaseUrl,
  validateQaDatabaseTarget,
  type QaDatabaseTarget,
} from './qa-database-safety.js';

const syntheticNonOperationalPassword = `non-operational-test-${randomUUID()}`;
const validQaUrl = new URL('postgresql://127.0.0.1:51994/rebuild_qa_v2?schema=public');
validQaUrl.username = 'rebuild_qa_app';
validQaUrl.password = syntheticNonOperationalPassword;

const valid: QaDatabaseTarget = {
  url: validQaUrl.toString(),
  database: 'rebuild_qa_v2',
  role: 'rebuild_qa_app',
  port: '51994',
  container: 'rebuild-qa-v2-b148e6acb629',
};

describe('isolated PostgreSQL QA target validation', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('accepts only the exact verified loopback database target', () => {
    expect(validateQaDatabaseTarget(valid)).toBe(valid.url);
  });

  it('accepts the dedicated fresh-migration database only with its matching URL', () => {
    const database = 'rebuild_qa_v2_fresh_migrations';
    const target = { ...valid, database, url: valid.url.replace('/rebuild_qa_v2?', `/${database}?`) };
    expect(validateQaDatabaseTarget(target)).toBe(target.url);
  });

  it.each([
    ['production database name', { database: 'production' }],
    ['shared database name', { database: 'rebuild_test_db' }],
    ['remote host', { url: valid.url.replace('127.0.0.1', 'db.internal') }],
    ['mismatched port', { url: valid.url.replace(':51994/', ':15437/') }],
    ['mismatched database', { url: valid.url.replace('/rebuild_qa_v2?', '/rebuild_test_db?') }],
    ['mismatched role', { url: valid.url.replace('rebuild_qa_app:', 'postgres:') }],
    ['unknown container', { container: 'qa-container' }],
    ['unknown allowlisted database', { database: 'rebuild_qa_v2_unreviewed' }],
    ['extra URL options', { url: valid.url + '&sslmode=disable' }],
    ['missing password', { url: 'postgresql://rebuild_qa_v2_app@127.0.0.1:51994/rebuild_qa_v2' }],
  ])('rejects %s', (_label, change) => {
    expect(() => validateQaDatabaseTarget({ ...valid, ...change })).toThrow();
  });

  it('fails closed when the explicit integration opt-in is missing', () => {
    vi.stubEnv('RUN_DATABASE_INTEGRATION', '0');
    vi.stubEnv('REBUILD_QA_DATABASE_URL', valid.url);
    vi.stubEnv('DATABASE_URL', valid.url);
    expect(() => requireQaDatabaseUrl()).toThrow('RUN_DATABASE_INTEGRATION=1');
  });

  it('rejects an inherited ordinary DATABASE_URL without explicit QA configuration', () => {
    vi.stubEnv('RUN_DATABASE_INTEGRATION', '1');
    vi.stubEnv('DATABASE_URL', valid.url);
    vi.stubEnv('REBUILD_QA_DATABASE_URL', '');
    expect(() => requireQaDatabaseUrl()).toThrow('explicit REBUILD_QA_DATABASE_URL');
  });

  it('rejects a DATABASE_URL that differs from the explicit QA URL', () => {
    vi.stubEnv('RUN_DATABASE_INTEGRATION', '1');
    vi.stubEnv('REBUILD_QA_DATABASE_URL', valid.url);
    vi.stubEnv('DATABASE_URL', valid.url.replace('rebuild_qa_v2?', 'rebuild_test_db?'));
    vi.stubEnv('REBUILD_QA_DATABASE_NAME', valid.database);
    vi.stubEnv('REBUILD_QA_DATABASE_ROLE', valid.role);
    vi.stubEnv('REBUILD_QA_DATABASE_PORT', valid.port);
    vi.stubEnv('REBUILD_QA_CONTAINER', valid.container);
    expect(() => requireQaDatabaseUrl()).toThrow('must equal the explicit QA URL');
  });
});
