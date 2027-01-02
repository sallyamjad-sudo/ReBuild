import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const backend = fileURLToPath(new URL('../', import.meta.url));
const role = 'rebuild_qa_app';
const localConfigPath = new URL('../.env.qa-local', import.meta.url);
let localConfig = '';
try {
  localConfig = readFileSync(localConfigPath, 'utf8');
} catch {
  // CI provides the same explicit target through environment variables.
}
const configured = (key) =>
  process.env[key] ??
  localConfig
    .split(/\r?\n/)
    .find((value) => value.startsWith(`${key}=`))
    ?.slice(key.length + 1);
const baseUrl =
  configured('REBUILD_QA_DATABASE_URL') ?? configured('DATABASE_URL');
if (!baseUrl)
  throw new Error('Missing explicit ignored local or CI QA configuration');
const parsedBase = new URL(baseUrl);
const container = configured('REBUILD_QA_CONTAINER');
const expectedPort = parsedBase.port;
const volume = container ? `${container}-data` : '';
if (
  parsedBase.protocol !== 'postgresql:' ||
  parsedBase.hostname !== '127.0.0.1' ||
  !/^\d{2,5}$/.test(expectedPort) ||
  Number(expectedPort) < 1024 ||
  Number(expectedPort) > 65535 ||
  parsedBase.pathname !== '/rebuild_qa_v2' ||
  decodeURIComponent(parsedBase.username) !== role ||
  !parsedBase.password ||
  !/^rebuild-qa-v2-[a-f0-9]{12}$/.test(container ?? '')
)
  throw new Error(
    'Local configuration does not point to the allowlisted QA database',
  );

const format =
  '{{.Name}}|{{.Config.Image}}|{{.State.Status}}|{{range $p,$bindings := .NetworkSettings.Ports}}{{range $bindings}}{{.HostIp}}:{{.HostPort}}->{{$p}};{{end}}{{end}}|{{range .Mounts}}{{.Name}};{{end}}';
const inspected = spawnSync(
  'docker',
  ['inspect', '--format', format, container],
  {
    encoding: 'utf8',
  },
);
if (inspected.status !== 0) throw new Error('QA container inspection failed');
const [name, image, status, ports, mounts] = inspected.stdout
  .trim()
  .replace(/^\//, '')
  .split('|');
if (
  name !== container ||
  image !== 'postgres:17' ||
  status !== 'running' ||
  ports !== `127.0.0.1:${expectedPort}->5432/tcp;` ||
  mounts !== `${volume};`
)
  throw new Error(
    'QA container identity, image, status, loopback binding, or volume mismatch',
  );

const suites = [
  [
    'unit',
    'src/approvals/approvals.integration.spec.ts',
    'rebuild_qa_v2_approvals_db',
  ],
  ['e2e', 'test/approvals.e2e-spec.ts', 'rebuild_qa_v2_approvals_http'],
  ['e2e', 'test/damage-waste.e2e-spec.ts', 'rebuild_qa_v2_damage_waste'],
  ['e2e', 'test/inventory.e2e-spec.ts', 'rebuild_qa_v2_inventory'],
  [
    'e2e',
    'test/material-matching.e2e-spec.ts',
    'rebuild_qa_v2_material_matching_http',
  ],
  [
    'unit',
    'src/material-matching/match-confirmation.integration.spec.ts',
    'rebuild_qa_v2_matching_confirmation',
  ],
  ['e2e', 'test/projects.e2e-spec.ts', 'rebuild_qa_v2_projects'],
  [
    'unit',
    'src/project-fulfillment/project-fulfillment.database.spec.ts',
    'rebuild_qa_v2_fulfillment',
  ],
  [
    'unit',
    'src/supplier-intelligence/supplier-intelligence.database.spec.ts',
    'rebuild_qa_v2_supplier_intel',
  ],
  [
    'unit',
    'src/project-analytics/project-analytics.database.spec.ts',
    'rebuild_qa_v2_analytics',
  ],
  [
    'unit',
    'src/predictive-analytics/predictive-analytics.database.spec.ts',
    'rebuild_qa_v2_predictive',
  ],
  ['e2e', 'test/traceability.e2e-spec.ts', 'rebuild_qa_v2_traceability'],
  [
    'e2e',
    'test/transfer-logistics.e2e-spec.ts',
    'rebuild_qa_v2_transfer_logistics',
  ],
  [
    'unit',
    'src/surplus-shortage-demand/surplus-shortage.database.spec.ts',
    'rebuild_qa_v2_features_4_6',
  ],
  ['browser', 'test/browser-qa.mjs', 'rebuild_qa_v2_browser'],
];
const only = process.argv
  .find((arg) => arg.startsWith('--only='))
  ?.slice('--only='.length);
const selectedSuites = only
  ? suites.filter(([, file, database]) => file === only || database === only)
  : suites;
if (only && selectedSuites.length !== 1)
  throw new Error(
    'Requested PostgreSQL suite is not in the fixed QA suite list',
  );

for (const [kind, file, database] of selectedSuites) {
  const url = new URL(baseUrl);
  url.pathname = `/${database}`;
  const env = {
    ...process.env,
    DATABASE_URL: url.href,
    REBUILD_QA_DATABASE_URL: url.href,
    REBUILD_QA_DATABASE_NAME: database,
    REBUILD_QA_DATABASE_ROLE: role,
    REBUILD_QA_DATABASE_PORT: expectedPort,
    REBUILD_QA_CONTAINER: container,
    JWT_SECRET: randomBytes(48).toString('base64url'),
    RUN_DATABASE_INTEGRATION: '1',
    RUN_DB_INTEGRATION: '1',
    RUN_FEATURE7_DB_INTEGRATION: '1',
    RUN_FEATURE8_DB_INTEGRATION: '1',
    RUN_FEATURE9_DB_INTEGRATION: '1',
    RUN_FEATURE10_DB_INTEGRATION: '1',
    RUN_FEATURE46_DB_INTEGRATION: '1',
    RUN_BROWSER_QA: '1',
  };
  const migrationStatus = spawnSync(
    process.execPath,
    [
      'node_modules/prisma/build/index.js',
      'migrate',
      'status',
      '--config',
      'prisma7.config.ts',
    ],
    { cwd: backend, env, encoding: 'utf8' },
  );
  if (migrationStatus.status !== 0) {
    process.stderr.write(migrationStatus.stdout ?? '');
    process.stderr.write(migrationStatus.stderr ?? '');
    throw new Error(
      `Migration status failed before PostgreSQL suite: ${database}`,
    );
  }
  const config =
    kind === 'unit' ? './vitest.config.ts' : './vitest.config.e2e.ts';
  const args =
    kind === 'browser'
      ? [file]
      : [
          'node_modules/vitest/vitest.mjs',
          'run',
          '--config',
          config,
          file,
          '--maxWorkers=1',
          '--testTimeout=30000',
        ];
  const status = spawnSync(process.execPath, args, {
    cwd: backend,
    env,
    stdio: 'inherit',
  });
  if (status.status !== 0) throw new Error(`PostgreSQL suite failed: ${file}`);
}
