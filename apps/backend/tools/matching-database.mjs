import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import pg from 'pg';

const [environment, action, ...args] = process.argv.slice(2);
const database = { acceptance: 'rebuild_matching_qa', test: 'rebuild_test_db' }[environment];
const commands = {
  migrate: ['node_modules/prisma/build/index.js', 'migrate', 'deploy', '--config', 'prisma7.config.ts'],
  demo: ['node_modules/tsx/dist/cli.mjs', 'prisma/matching-demo.ts'],
  'damage-demo': ['--input-type=module', '-e', [
    'import { createServer } from "vite"',
    'const server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false } })',
    'try { await server.ssrLoadModule("/prisma/damage-demo.ts") } finally { await server.close() }',
  ].join('\n')],
  'traceability-demo': ['--input-type=module', '-e', [
    'import { createServer } from "vite"',
    'const server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false } })',
    'try { await server.ssrLoadModule("/prisma/traceability-demo.ts") } finally { await server.close() }',
  ].join('\n')],
  serve: ['dist/main.js'],
  test: ['node_modules/vitest/vitest.mjs', 'run', ...args],
  http: ['node_modules/vitest/vitest.mjs', 'run', '--config', 'vitest.config.e2e.ts', ...args],
};
if (!database || !Object.hasOwn(commands, action) || (['demo', 'damage-demo', 'traceability-demo'].includes(action) && environment !== 'acceptance')) {
  throw new Error('Choose acceptance or test, followed by migrate, demo, damage-demo, traceability-demo, serve, test, or http');
}
const url = new URL(process.env.MATCHING_LOCAL_DATABASE_URL ?? process.env.DATABASE_URL ?? '');
if (!['localhost', '127.0.0.1'].includes(url.hostname) || url.port !== '15433') {
  throw new Error('Expected the local ReBuild PostgreSQL instance at 127.0.0.1:15433');
}
url.hostname = '127.0.0.1';
url.pathname = '/' + database;
const client = new pg.Client({ connectionString: url.href, connectionTimeoutMillis: 5000 });
try {
  await client.connect();
  const { rows } = await client.query('SELECT current_database() AS name');
  if (rows[0]?.name !== database) throw new Error('Unexpected database connection');
  console.log(`Verified 127.0.0.1:15433/${database}`);
} finally {
  await client.end();
}
const child = spawn(process.execPath, commands[action], {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: url.href, JWT_SECRET: randomBytes(32).toString('hex'),
    ...(action === 'serve' ? { HOST: '127.0.0.1', PORT: process.env.PORT ?? '3015' } : {}),
    RUN_DB_INTEGRATION: action === 'test' || action === 'http' ? '1' : '0' },
});
child.on('error', (error) => { console.error(error.message); process.exitCode = 1; });
child.on('exit', (code) => { process.exitCode = code ?? 1; });
