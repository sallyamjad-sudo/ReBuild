import { execFileSync } from 'node:child_process';

export type QaDatabaseTarget = {
  url: string;
  database: string;
  role: string;
  port: string;
  container: string;
};

const approvedDatabases = new Set([
  'rebuild_qa_v2',
  'rebuild_qa_v2_approvals_db',
  'rebuild_qa_v2_approvals_http',
  'rebuild_qa_v2_damage_waste',
  'rebuild_qa_v2_fulfillment',
  'rebuild_qa_v2_inventory',
  'rebuild_qa_v2_matching_confirmation',
  'rebuild_qa_v2_material_matching_http',
  'rebuild_qa_v2_predictive',
  'rebuild_qa_v2_projects',
  'rebuild_qa_v2_supplier_intel',
  'rebuild_qa_v2_traceability',
  'rebuild_qa_v2_transfer_logistics',
  'rebuild_qa_v2_analytics',
  'rebuild_qa_v2_features_4_6',
  'rebuild_qa_v2_browser',
  'rebuild_qa_v2_fresh_migrations',
  'rebuild_qa_v2_upgrade_path',
]);
const rolePattern = /^rebuild_qa_app$/;
const containerPattern = /^rebuild-qa-v2-[a-f0-9]{12}$/;

export function validateQaDatabaseTarget(target: QaDatabaseTarget): string {
  if (!target.url || !target.database || !target.role || !target.port || !target.container)
    throw new Error('Complete isolated QA database configuration is required');
  if (!approvedDatabases.has(target.database))
    throw new Error('QA database name is not allowlisted');
  if (!rolePattern.test(target.role))
    throw new Error('QA database role is not allowlisted');
  if (!/^\d{2,5}$/.test(target.port) || Number(target.port) < 1024 || Number(target.port) > 65535)
    throw new Error('QA database port is invalid');
  if (!containerPattern.test(target.container))
    throw new Error('QA container identity is not allowlisted');

  let url: URL;
  try {
    url = new URL(target.url);
  } catch {
    throw new Error('QA database URL is malformed');
  }
  if (
    url.protocol !== 'postgresql:' ||
    url.hostname !== '127.0.0.1' ||
    url.port !== target.port ||
    url.pathname !== `/${target.database}` ||
    decodeURIComponent(url.username) !== target.role ||
    !url.password ||
    (url.search !== '' && url.search !== '?schema=public') ||
    url.hash
  )
    throw new Error('QA database URL does not match the exact allowlisted target');
  return url.href;
}

export function requireQaDatabaseUrl(raw = process.env.REBUILD_QA_DATABASE_URL): string {
  if (process.env.RUN_DATABASE_INTEGRATION !== '1')
    throw new Error('PostgreSQL integration requires RUN_DATABASE_INTEGRATION=1');
  if (!raw || raw !== process.env.REBUILD_QA_DATABASE_URL)
    throw new Error('An explicit REBUILD_QA_DATABASE_URL is required');
  if (process.env.DATABASE_URL !== raw)
    throw new Error('DATABASE_URL must equal the explicit QA URL; no fallback is allowed');
  return validateQaDatabaseTarget({
    url: raw,
    database: process.env.REBUILD_QA_DATABASE_NAME ?? '',
    role: process.env.REBUILD_QA_DATABASE_ROLE ?? '',
    port: process.env.REBUILD_QA_DATABASE_PORT ?? '',
    container: process.env.REBUILD_QA_CONTAINER ?? '',
  });
}

export async function verifyQaDatabaseIdentity(db: {
  $queryRaw<T>(query: TemplateStringsArray): Promise<T>;
}) {
  const url = new URL(requireQaDatabaseUrl());
  const container = process.env.REBUILD_QA_CONTAINER!;
  const port = process.env.REBUILD_QA_DATABASE_PORT!;
  const metadataFormat = '{{.Name}}|{{.Config.Image}}|{{.State.Status}}|{{range $p,$bindings := .NetworkSettings.Ports}}{{range $bindings}}{{.HostIp}}:{{.HostPort}}->{{$p}};{{end}}{{end}}|{{range .Mounts}}{{.Name}};{{end}}';
  let metadata: string;
  try {
    metadata = execFileSync('docker', ['inspect', '--format', metadataFormat, container], {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    throw new Error('Could not verify the allowlisted QA container through Docker');
  }
  const [name, image, status, ports, mounts] = metadata.replace(/^\//, '').split('|');
  if (
    name !== container ||
    image !== 'postgres:17' ||
    status !== 'running' ||
    ports !== `127.0.0.1:${port}->5432/tcp;` ||
    mounts !== `${container}-data;`
  )
    throw new Error('Docker container identity or isolation does not match the QA allowlist');
  const [identity] = await db.$queryRaw<
    Array<{ database: string; role: string; is_superuser: boolean; can_create_db: boolean; can_create_role: boolean }>
  >`SELECT current_database() AS database, current_user AS role,
      (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS is_superuser,
      (SELECT rolcreatedb FROM pg_roles WHERE rolname = current_user) AS can_create_db,
      (SELECT rolcreaterole FROM pg_roles WHERE rolname = current_user) AS can_create_role`;
  if (
    !identity ||
    identity.database !== url.pathname.slice(1) ||
    identity.role !== decodeURIComponent(url.username) ||
    identity.is_superuser ||
    identity.can_create_db ||
    identity.can_create_role
  )
    throw new Error('Connected PostgreSQL identity does not match the restricted QA target');
}
