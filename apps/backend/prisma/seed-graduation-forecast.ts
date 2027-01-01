import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { AuthorizationService } from '../src/auth/authorization.service.js';
import { MaterialRequestsService } from '../src/material-requests/material-requests.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { assertGraduationSeedTarget } from './graduation-seed-target.js';
import { decideForecastFixtureRecovery } from './forecast-fixture-recovery.js';

const databaseName = 'rebuild_graduation_acceptance';
const databaseRole = 'rebuild_graduation_app';
const fixture = 'SYNTHETIC_GRADUATION_FORECAST_TOWER_STEEL_V1';
const anomalyFixture = 'SYNTHETIC_GRADUATION_ANOMALY_TOWER_STEEL_V1';
const weeks = 8;
const quantity = '2.000';
const anomalyQuantity = '6.000';
const unit = 'kg';
const actorEmail = 'demo.pm@rebuild.demo';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required');
assertGraduationSeedTarget(databaseUrl, process.env.NODE_ENV);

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
    throw new Error('Refusing: PostgreSQL identity is not the isolated acceptance role');

  const companies = await prisma.company.findMany({
    where: { name: 'ReBuild Demo Company', status: 'ACTIVE' },
    select: { id: true },
  });
  if (companies.length !== 1)
    throw new Error(`Refusing: expected one active demo company; found ${companies.length}`);
  const company = companies[0]!;
  const projects = await prisma.project.findMany({
    where: { companyId: company.id, code: 'DEMO-TOWER', status: 'ACTIVE' },
    select: { id: true },
  });
  if (projects.length !== 1)
    throw new Error(`Refusing: expected one active DEMO-TOWER project; found ${projects.length}`);
  const project = projects[0]!;
  const site = await prisma.site.findFirst({
    where: { projectId: project.id, status: 'ACTIVE' },
    orderBy: { name: 'asc' },
    select: { id: true },
  });
  const material = await prisma.material.findUnique({
    where: { code: 'STEEL-REBAR-16' },
    select: { id: true, baseUnit: true, isActive: true },
  });
  const actor = await prisma.user.findUnique({
    where: { email: actorEmail },
    select: { id: true, status: true },
  });
  if (!site || !material?.isActive || material.baseUnit !== unit || actor?.status !== 'ACTIVE')
    throw new Error('Refusing: the expected Tower site, active material, or synthetic PM is unavailable');

  const existingFixture = await prisma.materialRequest.findMany({
    where: {
      companyId: company.id,
      notes: { startsWith: `[${fixture}] week-` },
    },
    include: { materialRequestItems: true },
  });
  const existingByWeek = new Map<number, (typeof existingFixture)[number]>();
  const anchors: Date[] = [];
  for (const row of existingFixture) {
    const match = row.notes?.match(
      /^\[SYNTHETIC_GRADUATION_FORECAST_TOWER_STEEL_V1\] week-(\d{2})(?:\|fixture-start=(.+))?$/,
    );
    if (!match) throw new Error('Refusing: malformed synthetic forecast marker');
    const index = Number(match[1]) - 1;
    if (index < 0 || index >= weeks || existingByWeek.has(index))
      throw new Error('Refusing: duplicate or invalid synthetic forecast week marker');
    existingByWeek.set(index, row);
    if (match[2]) {
      const anchor = new Date(match[2]);
      if (!Number.isFinite(+anchor) || anchor.toISOString() !== match[2])
        throw new Error('Refusing: malformed synthetic forecast recovery anchor');
      anchors.push(anchor);
    } else if (row.status === 'SUBMITTED' && row.createdAt < new Date()) {
      anchors.push(new Date(row.createdAt.getTime() - index * 7 * 86_400_000 - 12 * 3_600_000));
    }
  }

  const now = new Date();
  const today = new Date(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`);
  const weekMs = 7 * 86_400_000;
  const historyStart = anchors[0] ?? new Date(today.getTime() - weeks * weekMs);
  if (anchors.some((anchor) => anchor.getTime() !== historyStart.getTime()))
    throw new Error('Refusing: existing synthetic forecast requests use inconsistent dates');
  const historyEnd = new Date(historyStart.getTime() + weeks * weekMs);
  if (historyEnd > today)
    throw new Error('Refusing: synthetic forecast history extends into an incomplete UTC day');

  // Preflight every existing week before creating or recovering any records.
  for (const [index, row] of existingByWeek) {
    const marker = `[${fixture}] week-${String(index + 1).padStart(2, '0')}`;
    const recoveryMarker = `${marker}|fixture-start=${historyStart.toISOString()}`;
    const expectedAt = new Date(historyStart.getTime() + index * weekMs + 12 * 3_600_000);
    if (
      decideForecastFixtureRecovery({
        row,
        marker,
        recoveryMarker,
        companyId: company.id,
        projectId: project.id,
        siteId: site.id,
        actorId: actor.id,
        materialId: material.id,
        quantity,
        unit,
        expectedAt,
        todayStart: today,
      }) === 'conflict'
    )
      throw new Error(`Refusing: conflicting persisted synthetic forecast record ${marker}`);
  }

  const anomalyMarker = `[${anomalyFixture}] last-week-spike`;
  const anomalyRecoveryMarker = `${anomalyMarker}|fixture-start=${historyStart.toISOString()}`;
  const anomalyAt = new Date(historyStart.getTime() + (weeks - 1) * weekMs + 12 * 3_600_000);
  const existingAnomalyRows = await prisma.materialRequest.findMany({
    where: { companyId: company.id, notes: { startsWith: anomalyMarker } },
    include: { materialRequestItems: true },
  });
  if (existingAnomalyRows.length > 1)
    throw new Error('Refusing: duplicate synthetic graduation anomaly fixture');
  const existingAnomaly = existingAnomalyRows[0];
  if (
    existingAnomaly &&
    decideForecastFixtureRecovery({
      row: existingAnomaly,
      marker: anomalyMarker,
      recoveryMarker: anomalyRecoveryMarker,
      companyId: company.id,
      projectId: project.id,
      siteId: site.id,
      actorId: actor.id,
      materialId: material.id,
      quantity: anomalyQuantity,
      unit,
      expectedAt: anomalyAt,
      todayStart: today,
    }) === 'conflict'
  )
    throw new Error('Refusing: conflicting synthetic graduation anomaly fixture');

  const auth = new AuthorizationService(prisma as unknown as PrismaService);
  const requests = new MaterialRequestsService(
    prisma as unknown as PrismaService,
    auth,
  );
  let inserted = 0;
  let reused = 0;
  let recovered = 0;

  for (let index = 0; index < weeks; index++) {
    const week = String(index + 1).padStart(2, '0');
    const marker = `[${fixture}] week-${week}`;
    const recoveryMarker = `${marker}|fixture-start=${historyStart.toISOString()}`;
    const expectedAt = new Date(historyStart.getTime() + index * weekMs + 12 * 3_600_000);
    const existing = existingByWeek.get(index);
    let requestId: string;
    let wasRecovered = false;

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
        expectedAt,
        todayStart: today,
      });
      if (decision === 'conflict')
        throw new Error(`Refusing: conflicting persisted synthetic forecast record ${marker}`);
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
        data: { notes: marker, createdAt: expectedAt, updatedAt: expectedAt },
      });
      if (updated.count !== 1)
        throw new Error(`Refusing: submitted fixture request changed before timestamping (${marker})`);
      await tx.auditLog.create({
        data: {
          companyId: company.id,
          actorUserId: actor.id,
          entityType: 'MaterialRequest',
          entityId: requestId,
          action: wasRecovered
            ? 'SYNTHETIC_GRADUATION_FORECAST_FIXTURE_RECOVERED'
            : 'SYNTHETIC_GRADUATION_FORECAST_FIXTURE',
          occurredAt: new Date(),
          newValues: {
            fixture,
            historicalCreatedAt: expectedAt.toISOString(),
            projectCode: 'DEMO-TOWER',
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

  let anomalyInserted = 0;
  let anomalyReused = 0;
  let anomalyRecovered = 0;
  let anomalyRequestId: string;
  let recoverAnomaly = false;
  if (existingAnomaly) {
    const decision = decideForecastFixtureRecovery({
      row: existingAnomaly,
      marker: anomalyMarker,
      recoveryMarker: anomalyRecoveryMarker,
      companyId: company.id,
      projectId: project.id,
      siteId: site.id,
      actorId: actor.id,
      materialId: material.id,
      quantity: anomalyQuantity,
      unit,
      expectedAt: anomalyAt,
      todayStart: today,
    });
    if (decision === 'conflict')
      throw new Error('Refusing: synthetic graduation anomaly changed after preflight');
    anomalyRequestId = existingAnomaly.id;
    if (decision === 'reuse') anomalyReused++;
    else {
      if (existingAnomaly.status === 'DRAFT')
        await requests.submit(anomalyRequestId, actor.id);
      recoverAnomaly = true;
    }
  } else {
    const created = await requests.create(
      {
        companyId: company.id,
        projectId: project.id,
        siteId: site.id,
        priority: 'NORMAL',
        notes: anomalyRecoveryMarker,
        items: [{ materialId: material.id, requestedQuantity: anomalyQuantity, unit }],
      },
      actor.id,
    );
    anomalyRequestId = created.id;
    await requests.submit(anomalyRequestId, actor.id);
  }
  if (existingAnomaly?.status !== 'SUBMITTED' || recoverAnomaly) {
    await prisma.$transaction(async (tx) => {
      const updated = await tx.materialRequest.updateMany({
        where: {
          id: anomalyRequestId,
          companyId: company.id,
          projectId: project.id,
          siteId: site.id,
          requestedById: actor.id,
          status: 'SUBMITTED',
          notes: { in: [anomalyMarker, anomalyRecoveryMarker] },
        },
        data: { notes: anomalyMarker, createdAt: anomalyAt, updatedAt: anomalyAt },
      });
      if (updated.count !== 1)
        throw new Error('Refusing: anomaly fixture changed before historical timestamping');
      await tx.auditLog.create({
        data: {
          companyId: company.id,
          actorUserId: actor.id,
          entityType: 'MaterialRequest',
          entityId: anomalyRequestId,
          action: recoverAnomaly
            ? 'SYNTHETIC_GRADUATION_ANOMALY_FIXTURE_RECOVERED'
            : 'SYNTHETIC_GRADUATION_ANOMALY_FIXTURE',
          occurredAt: new Date(),
          newValues: {
            fixture: anomalyFixture,
            historicalCreatedAt: anomalyAt.toISOString(),
            projectCode: 'DEMO-TOWER',
            materialCode: 'STEEL-REBAR-16',
            quantity: anomalyQuantity,
            unit,
            submittedThroughService: true,
            recoveredAfterPartialCreation: recoverAnomaly,
          },
        },
      });
    });
    if (recoverAnomaly) anomalyRecovered++;
    else anomalyInserted++;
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
    throw new Error('Synthetic graduation forecast relationship verification failed');
  const persistedAnomaly = await prisma.materialRequest.findMany({
    where: {
      companyId: company.id,
      projectId: project.id,
      siteId: site.id,
      notes: anomalyMarker,
    },
    include: { materialRequestItems: { include: { material: true } } },
  });
  if (
    persistedAnomaly.length !== 1 ||
    persistedAnomaly[0]?.status !== 'SUBMITTED' ||
    persistedAnomaly[0]?.createdAt.getTime() !== anomalyAt.getTime() ||
    persistedAnomaly[0]?.materialRequestItems.length !== 1 ||
    persistedAnomaly[0]?.materialRequestItems[0]?.material.code !== 'STEEL-REBAR-16' ||
    !persistedAnomaly[0]?.materialRequestItems[0]?.requestedQuantity.eq(anomalyQuantity) ||
    persistedAnomaly[0]?.materialRequestItems[0]?.unit !== unit
  )
    throw new Error('Synthetic anomaly fixture relationship verification failed');
  const syntheticMovements = await prisma.stockMovement.count({
    where: {
      OR: [
        { reason: { contains: fixture } },
        { reason: { contains: anomalyFixture } },
      ],
    },
  });
  if (syntheticMovements !== 0)
    throw new Error('Synthetic demand history must not create stock movements');

  console.log(
    JSON.stringify({
      database: identity.database,
      databaseUser: identity.role,
      project: 'DEMO-TOWER',
      material: 'STEEL-REBAR-16',
      weeklyQuantity: quantity,
      unit,
      historyWeeks: weeks,
      rowsInserted: inserted,
      rowsReused: reused,
      rowsRecovered: recovered,
      anomalyFixture: {
        material: 'STEEL-REBAR-16',
        additionalQuantity: anomalyQuantity,
        unit,
        rowsInserted: anomalyInserted,
        rowsReused: anomalyReused,
        rowsRecovered: anomalyRecovered,
      },
      allRequestsSubmitted: true,
      stockMovementsCreated: syntheticMovements,
      idempotent:
        inserted === 0 && reused === weeks && anomalyInserted === 0 && anomalyReused === 1,
    }),
  );
} finally {
  await prisma.$disconnect();
}
