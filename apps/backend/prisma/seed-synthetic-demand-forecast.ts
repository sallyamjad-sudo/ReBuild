import 'dotenv/config';
import { spawnSync } from 'node:child_process';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { AuthorizationService } from '../src/auth/authorization.service.js';
import { MaterialRequestsService } from '../src/material-requests/material-requests.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { decideForecastFixtureRecovery } from './forecast-fixture-recovery.js';

const containerId = 'a43b2e708ef7';
const databaseName = 'rebuild_demo';
const databaseRole = 'rebuild_forecast_fixture';
const port = '55432';
const actorId = 'c92a1384-a069-4147-8e1e-ca1a4039e52a';
const fixture = 'SYNTHETIC_DEMAND_FORECAST_TOWER_STEEL_V1';
const weeks = 8;
const quantity = '2.000';
const unit = 'kg';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required');
const url = new URL(databaseUrl);
if (
  !['127.0.0.1', 'localhost'].includes(url.hostname) ||
  url.port !== port ||
  url.pathname !== `/${databaseName}`
)
  throw new Error('Refusing: target URL is not the isolated local demo database');

const docker = spawnSync(
  'docker',
  [
    'inspect',
    '--format',
    '{{.Id}}|{{.Name}}|{{.Config.Image}}|{{.State.Status}}|{{range $p,$bindings := .NetworkSettings.Ports}}{{range $bindings}}{{.HostIp}}:{{.HostPort}}->{{$p}};{{end}}{{end}}',
    'rebuild-demo',
  ],
  { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
);
if (docker.status !== 0)
  throw new Error('Refusing: Docker identity cannot be verified in this session');
const [actualId, rawName, image, status, ports] = docker.stdout.trim().split('|');
const name = rawName?.replace(/^\//, '');
if (
  !actualId?.startsWith(containerId) ||
  name !== 'rebuild-demo' ||
  image !== 'postgres:17' ||
  status !== 'running' ||
  ports !== `127.0.0.1:${port}->5432/tcp;`
)
  throw new Error('Refusing: Docker identity or loopback mapping differs from the allowlist');

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: databaseUrl }),
});

try {
  const [identity] = await prisma.$queryRaw<
    Array<{ database: string; role: string; is_superuser: boolean }>
  >`SELECT current_database() AS database, current_user AS role,
    (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS is_superuser`;
  if (
    identity?.database !== databaseName ||
    identity.role !== databaseRole ||
    identity.is_superuser
  )
    throw new Error('Refusing: PostgreSQL identity is not the restricted demo role');

  const company = await prisma.company.findFirst({
    where: { name: 'ReBuild Demo Company', status: 'ACTIVE' },
    select: { id: true },
  });
  const project = await prisma.project.findFirst({
    where: { code: 'DEMO-TOWER', companyId: company?.id, status: 'ACTIVE' },
    select: { id: true, companyId: true },
  });
  const site = await prisma.site.findFirst({
    where: { projectId: project?.id, status: 'ACTIVE' },
    orderBy: { name: 'asc' },
    select: { id: true },
  });
  const material = await prisma.material.findFirst({
    where: { code: 'STEEL-REBAR-16', isActive: true },
    select: { id: true, baseUnit: true },
  });
  const actor = await prisma.user.findUnique({
    where: { id: actorId },
    select: { id: true, status: true },
  });
  if (
    !company ||
    !project ||
    !site ||
    !material ||
    material.baseUnit !== unit ||
    actor?.status !== 'ACTIVE'
  )
    throw new Error('Refusing: expected active Tower, site, PM actor, and STEEL-REBAR-16/kg');

  const auth = new AuthorizationService(prisma as unknown as PrismaService);
  const requests = new MaterialRequestsService(
    prisma as unknown as PrismaService,
    auth,
  );
  const weekMs = 7 * 86_400_000;
  const now = new Date();
  const today = new Date(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`);
  const existingFixture = await prisma.materialRequest.findMany({
    where: {
      companyId: company.id,
      notes: { startsWith: `[${fixture}] week-` },
    },
    include: { materialRequestItems: true },
  });
  const anchors: Date[] = [];
  const existingByWeek = new Map<number, (typeof existingFixture)[number]>();
  for (const row of existingFixture) {
    const match = row.notes?.match(/^\[SYNTHETIC_DEMAND_FORECAST_TOWER_STEEL_V1\] week-(\d{2})(?:\|fixture-start=(.+))?$/);
    if (!match) throw new Error('Refusing: malformed synthetic demand fixture marker');
    const index = Number(match[1]) - 1;
    if (index < 0 || index >= weeks || existingByWeek.has(index))
      throw new Error('Refusing: duplicate or invalid synthetic demand week marker');
    existingByWeek.set(index, row);
    if (match[2]) {
      const anchor = new Date(match[2]);
      if (!Number.isFinite(+anchor) || anchor.toISOString() !== match[2])
        throw new Error('Refusing: malformed recovery anchor in synthetic demand marker');
      anchors.push(anchor);
    } else if (row.status === 'SUBMITTED' && row.createdAt < today) {
      anchors.push(new Date(row.createdAt.getTime() - index * weekMs - 12 * 3_600_000));
    }
  }
  const historyStart = anchors[0] ?? new Date(today.getTime() - weeks * weekMs);
  if (anchors.some((anchor) => anchor.getTime() !== historyStart.getTime()))
    throw new Error('Refusing: existing synthetic demand requests use inconsistent weekly dates');
  const historyEnd = new Date(historyStart.getTime() + weeks * weekMs);
  if (historyEnd > today)
    throw new Error('Refusing: fixture history window extends beyond the current completed UTC day');
  let inserted = 0;
  let reused = 0;
  let recovered = 0;

  for (let index = 0; index < weeks; index++) {
    const week = String(index + 1).padStart(2, '0');
    const historicalAt = new Date(
      historyStart.getTime() + index * 7 * 86_400_000 + 12 * 3_600_000,
    );
    const marker = `[${fixture}] week-${week}`;
    const recoveryMarker = `${marker}|fixture-start=${historyStart.toISOString()}`;
    if (historicalAt >= historyEnd)
      throw new Error(`Refusing: event week-${week} is outside the completed history window`);

    let requestId: string;
    let wasRecovered = false;
    const existing = existingByWeek.get(index);
    if (existing) {
      const decision = decideForecastFixtureRecovery({
        row: existing,
        marker,
        recoveryMarker,
        companyId: company.id,
        projectId: project.id,
        siteId: site.id,
        actorId: actor.id,
        materialId: material.id,
        quantity,
        unit,
        expectedAt: historicalAt,
        todayStart: today,
      });
      if (decision === 'conflict')
        throw new Error(`Refusing: conflicting persisted fixture record ${marker}`);
      requestId = existing.id;
      if (decision === 'reuse') {
        reused++;
        continue;
      }
      if (existing.status === 'DRAFT') await requests.submit(requestId, actor.id);
      wasRecovered = true;
    } else {
      const created = await requests.create(
        {
          companyId: company.id,
          projectId: project.id,
          siteId: site.id,
          priority: 'NORMAL',
          notes: recoveryMarker,
          items: [{ materialId: material.id, requestedQuantity: quantity, unit }],
        },
        actor.id,
      );
      requestId = created.id;
      await requests.submit(requestId, actor.id);
    }

    await prisma.$transaction(async (tx) => {
      const updated = await tx.materialRequest.updateMany({
        where: {
          id: requestId,
          companyId: company.id,
          projectId: project.id,
          siteId: site.id,
          requestedById: actor.id,
          status: 'SUBMITTED',
          notes: { in: [marker, recoveryMarker] },
        },
        data: { notes: marker, createdAt: historicalAt, updatedAt: historicalAt },
      });
      if (updated.count !== 1)
        throw new Error(`Refusing: submitted request changed before fixture timestamping (${marker})`);
      await tx.auditLog.create({
        select: { id: true },
        data: {
          companyId: company.id,
          actorUserId: actor.id,
          entityType: 'MaterialRequest',
          entityId: requestId,
          action: wasRecovered ? 'SYNTHETIC_DEMAND_FORECAST_FIXTURE_RECOVERED' : 'SYNTHETIC_DEMAND_FORECAST_FIXTURE',
          occurredAt: new Date(),
          newValues: {
            fixture,
            historicalCreatedAt: historicalAt.toISOString(),
            materialCode: 'STEEL-REBAR-16',
            quantity,
            unit,
            submittedThroughService: true,
            recoveredAfterPartialCreation: wasRecovered,
          },
        },
      });
    });
    if (wasRecovered) recovered++;
    else inserted++;
  }

  const persisted = await prisma.materialRequest.findMany({
    where: {
      companyId: company.id,
      projectId: project.id,
      siteId: site.id,
      notes: { startsWith: `[${fixture}] week-` },
    },
    include: { materialRequestItems: { include: { material: true } } },
    orderBy: { createdAt: 'asc' },
  });
  if (
    persisted.length !== weeks ||
    persisted.some(
      (row) =>
        row.status !== 'SUBMITTED' ||
        row.materialRequestItems.length !== 1 ||
        row.materialRequestItems[0]?.material.code !== 'STEEL-REBAR-16',
    )
  )
    throw new Error('Synthetic demand fixture failed persisted relationship checks');

  const changedStockMovements = await prisma.stockMovement.findMany({
    where: { reason: { contains: fixture } },
    select: { reason: true },
    take: 1,
  });
  if (changedStockMovements.length !== 0)
    throw new Error('Synthetic requested-demand fixture must not create stock movements');

  console.log(
    JSON.stringify({
      database: identity.database,
      databaseUser: identity.role,
      project: 'DEMO-TOWER',
      siteId: site.id,
      material: 'STEEL-REBAR-16',
      weeklyQuantity: quantity,
      unit,
      historyWeeks: weeks,
      rowsInserted: inserted,
      rowsReused: reused,
      rowsRecovered: recovered,
      allRequestsSubmitted: true,
      stockMovementsCreated: changedStockMovements.length,
      idempotent: inserted === 0 && reused === weeks,
    }),
  );
} finally {
  await prisma.$disconnect();
}
