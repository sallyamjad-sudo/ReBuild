import { spawnSync } from 'node:child_process';
import { assertDemoDatabaseTarget } from './seed-demo-accounts.js';

export type GraduationSeedEnvironment = Readonly<Record<string, string | undefined>>;

export type GraduationDockerIdentity = {
  id: string;
  name: string;
  image: string;
  status: string;
  ports: string;
  mounts: string;
};

type InspectContainer = (name: string) => GraduationDockerIdentity | undefined;

const containerPattern = /^rebuild-graduation-acceptance-[a-f0-9]{12}$/;
const databaseName = 'rebuild_graduation_acceptance';
const databaseRole = 'rebuild_graduation_app';

function inspectDockerContainer(name: string): GraduationDockerIdentity | undefined {
  const format =
    '{{.Id}}|{{.Name}}|{{.Config.Image}}|{{.State.Status}}|{{range $p,$b := .NetworkSettings.Ports}}{{range $b}}{{.HostIp}}:{{.HostPort}}->{{$p}};{{end}}{{end}}|{{range .Mounts}}{{.Name}};{{end}}';
  const result = spawnSync('docker', ['inspect', '--format', format, name], {
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  if (result.status !== 0 || !result.stdout) return undefined;
  const [id, rawName, image, status, ports, mounts] = result.stdout.trim().split('|');
  if (!id || !rawName || !image || !status || ports === undefined || mounts === undefined)
    return undefined;
  return { id, name: rawName.replace(/^\//, ''), image, status, ports, mounts };
}

/**
 * Keeps the ordinary demo seed allowlist unchanged. A fresh acceptance target
 * is allowed only with an explicit flag and a verified, unique PostgreSQL 17
 * container, loopback port, and volume.
 */
export function assertGraduationSeedTarget(
  databaseUrl: string,
  nodeEnv: string | undefined,
  environment: GraduationSeedEnvironment = process.env,
  inspect: InspectContainer = inspectDockerContainer,
) {
  if (environment.REBUILD_GRADUATION_ACCEPTANCE !== '1')
    return assertDemoDatabaseTarget(databaseUrl, nodeEnv);

  if (nodeEnv === 'production')
    throw new Error('Graduation acceptance seed is not allowed in production');
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error('Graduation acceptance seed requires a valid local database URL');
  }

  const container = environment.REBUILD_GRADUATION_ACCEPTANCE_CONTAINER;
  const port = environment.REBUILD_GRADUATION_ACCEPTANCE_PORT;
  if (
    url.protocol !== 'postgresql:' ||
    !['localhost', '127.0.0.1'].includes(url.hostname) ||
    !/^\d{2,5}$/.test(port ?? '') ||
    Number(port) < 1024 ||
    Number(port) > 65535 ||
    url.port !== port ||
    url.pathname !== `/${databaseName}` ||
    decodeURIComponent(url.username) !== databaseRole ||
    !url.password ||
    !containerPattern.test(container ?? '')
  )
    throw new Error('Graduation acceptance seed target is not the allowlisted isolated database');

  const identity = inspect(container!);
  if (
    !identity ||
    !/^[a-f0-9]{64}$/i.test(identity.id) ||
    identity.name !== container ||
    identity.image !== 'postgres:17' ||
    identity.status !== 'running' ||
    identity.ports !== `127.0.0.1:${port}->5432/tcp;` ||
    identity.mounts !== `${container}-data;`
  )
    throw new Error('Graduation acceptance Docker identity, port, or volume mismatch');

  return url;
}
