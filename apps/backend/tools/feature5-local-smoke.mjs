// Synthetic Feature 5 smoke fixture. The approved target must be disposable and local.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { hash } from 'argon2';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '../dist/generated/prisma/client.js';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

const target = 'rebuild_feature5_qa';
if (
  process.env.FEATURE5_QA_APPROVED !==
  'rebuild-feature5-db:15435/rebuild_feature5_qa'
) {
  throw new Error(
    'Explicit approval for the dedicated Feature 5 target is required',
  );
}
let dbUrl;
try {
  dbUrl = new URL(process.env.DATABASE_URL ?? 'about:blank');
} catch {
  throw new Error('Invalid Feature 5 database URL');
}
assert(
  dbUrl.protocol === 'postgresql:' &&
    dbUrl.hostname === '127.0.0.1' &&
    dbUrl.port === '15435' &&
    dbUrl.pathname === '/' + target &&
    dbUrl.username === target &&
    dbUrl.search === '' &&
    dbUrl.hash === '',
  'Unexpected Feature 5 database target',
);
const routing = 'http://127.0.0.1:15005';
assert(
  process.env.OPTIMIZATION_OSRM_URL === routing,
  'Unexpected Feature 5 routing endpoint',
);
assert(
  process.env.OPTIMIZATION_OSRM_PROFILE === 'driving',
  'Unexpected Feature 5 routing profile',
);
assert(process.env.PORT === '13005', 'Unexpected Feature 5 API port');
assert(
  (process.env.JWT_SECRET?.length ?? 0) >= 32,
  'An in-memory local JWT secret is required',
);
const api = 'http://127.0.0.1:13005';
const destination = [46.7, 24.7];
// Fictional facilities. Verify that the real graph can route each point before creating rows.
const supply = [
  { key: 'near-stock', point: [46.71, 24.71], qty: 3, fixed: 20, perKm: '0.1' },
  { key: 'far-stock', point: [46.78, 24.76], qty: 5, fixed: 2, perKm: '0.1' },
  {
    key: 'early-supplier',
    point: [46.735, 24.725],
    qty: 4,
    fixed: 1,
    perKm: '0.1',
    price: '1',
    leadHours: 2,
  },
  {
    key: 'late-supplier',
    point: [46.72, 24.71],
    qty: 10,
    fixed: 0,
    perKm: '0',
    price: '0.01',
    leadHours: 5,
  },
];
const decimal = (value) => new Prisma.Decimal(value);
const isPoint = (value) =>
  Array.isArray(value) &&
  value.length === 2 &&
  value.every(Number.isFinite) &&
  Math.abs(value[0]) <= 180 &&
  Math.abs(value[1]) <= 90;
const hasGeometry = (geometry) =>
  geometry?.type === 'LineString' &&
  Array.isArray(geometry.coordinates) &&
  geometry.coordinates.length >= 2 &&
  geometry.coordinates.every(isPoint);
const db = new PrismaClient({
  adapter: new PrismaPg({ connectionString: dbUrl.href }),
});

async function request(path, options) {
  const response = await fetch(api + path, {
    ...options,
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok)
    throw new Error('API ' + path + ' returned HTTP ' + response.status);
  return response.json();
}

let app;

async function main() {
  const [identity] = await db.$queryRaw`SELECT current_database() AS db,
    current_user AS usr, current_setting('cluster_name') AS cluster`;
  assert.deepEqual(identity, {
    db: target,
    usr: target,
    cluster: 'rebuild-feature5-local',
  });
  const [migration] = await db.$queryRaw`SELECT count(*)::int AS applied
    FROM "_prisma_migrations"
    WHERE migration_name = '20261203120000_fulfillment_optimization'
    AND finished_at IS NOT NULL AND rolled_back_at IS NULL`;
  assert.equal(
    migration.applied,
    1,
    'Feature 5 migration must already be applied',
  );

  for (const source of supply) {
    const url =
      routing +
      '/route/v1/driving/' +
      source.point.join(',') +
      ';' +
      destination.join(',') +
      '?overview=full&geometries=geojson&radiuses=250;250';
    const response = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    assert(response.ok, 'OSRM preflight HTTP failure for ' + source.key);
    const payload = await response.json();
    assert.equal(
      payload.code,
      'Ok',
      'OSRM could not verify the synthetic point: ' + source.key,
    );
    const route = payload.routes?.[0];
    assert(
      Number.isFinite(route?.distance) &&
        route.distance > 0 &&
        route.distance <= 40000 &&
        Number.isFinite(route.duration) &&
        route.duration > 0 &&
        route.duration <= 1800 &&
        hasGeometry(route.geometry),
      'Route exceeds the fixture bounds or lacks valid geometry: ' + source.key,
    );
    source.route = route;
  }

  const { AppModule } = await import('../dist/app.module.js');
  app = await NestFactory.create(AppModule, { logger: false });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: false },
    }),
  );
  await app.listen(13005, '127.0.0.1');

  const suffix = randomUUID().slice(0, 8);
  const name = 'SYNTHETIC Feature 5 QA ' + suffix;
  const email = 'feature5-' + suffix + '@example.invalid';
  const password = randomBytes(32).toString('base64url');
  const passwordHash = await hash(password);
  const now = new Date();
  const hours = (value) => new Date(+now + value * 3600000);
  const scenarios = [
    {
      name: 'transfer-only',
      quantity: 7,
      deadline: hours(1),
      expected: 'TRANSFER',
    },
    { name: 'mixed', quantity: 7, deadline: hours(4), expected: 'MIXED' },
    {
      name: 'purchase-only',
      quantity: 7,
      deadline: hours(8),
      expected: 'PURCHASE',
    },
    {
      name: 'infeasible-full-request',
      quantity: 23,
      deadline: hours(8),
      expected: null,
    },
  ];
  await db.$transaction(async (tx) => {
    const company = await tx.company.create({
      data: { name, status: 'ACTIVE' },
    });
    const companyId = company.id;
    const user = await tx.user.create({
      data: {
        email,
        passwordHash,
        firstName: 'Synthetic',
        lastName: 'QA',
        status: 'ACTIVE',
      },
    });
    const member = await tx.companyMember.create({
      data: { companyId, userId: user.id, status: 'ACTIVE' },
    });
    const role = await tx.role.create({
      data: { companyId, name, code: 'FEATURE5_QA' },
    });
    for (const action of ['run', 'read']) {
      const code = 'optimization.' + action;
      const permission = await tx.permission.upsert({
        where: { code },
        update: {},
        create: { code, resource: 'optimization', action },
      });
      assert(permission.isActive, 'Expected an active optimization permission');
      await tx.rolePermission.create({
        data: { roleId: role.id, permissionId: permission.id },
      });
    }
    await tx.roleAssignment.create({
      data: {
        companyMemberId: member.id,
        roleId: role.id,
        scopeType: 'COMPANY',
        assignedById: user.id,
        assignedAt: now,
      },
    });
    const project = await tx.project.create({
      data: { companyId, code: 'F5-' + suffix, name, status: 'ACTIVE' },
    });
    const site = await tx.site.create({
      data: {
        projectId: project.id,
        name: name + ' destination',
        status: 'ACTIVE',
      },
    });
    const category = await tx.materialCategory.create({
      data: { name, code: 'F5-' + suffix },
    });
    const material = await tx.material.create({
      data: {
        categoryId: category.id,
        name,
        code: 'F5-' + suffix,
        baseUnit: 'kg',
      },
    });
    const pointData = ([longitude, latitude]) => ({
      companyId,
      longitude,
      latitude,
      verifiedAt: now,
      verifiedById: user.id,
      timeZone: 'Asia/Riyadh',
      metadata: { synthetic: true, fixture: suffix },
    });
    const dest = await tx.fulfillmentLocation.create({
      data: { ...pointData(destination), siteId: site.id },
    });

    for (const source of supply) {
      let origin;
      if (source.price !== undefined) {
        const supplier = await tx.supplier.create({
          data: { companyId, name: name + ' ' + source.key, status: 'ACTIVE' },
        });
        origin = await tx.fulfillmentLocation.create({
          data: { ...pointData(source.point), supplierId: supplier.id },
        });
        const offer = await tx.supplierMaterialOffer.create({
          data: {
            supplierId: supplier.id,
            materialId: material.id,
            unitPrice: source.price,
            currencyCode: 'SAR',
            minimumOrderQuantity: 1,
          },
        });
        const quote = await tx.supplierQuotation.create({
          data: {
            offerId: offer.id,
            dispatchLocationId: origin.id,
            reference: name + ' ' + source.key,
            currencyCode: 'SAR',
            unit: 'kg',
            unitPrice: source.price,
            minimumQuantity: 1,
            handlingFee: 0,
            deliveryFee: 0,
            deliveryIncludesTransport: false,
            validFrom: now,
            validUntil: hours(12),
            approvedAt: now,
            approvedById: user.id,
          },
        });
        const commitment = await tx.supplierQuantityCommitment.create({
          data: {
            quotationId: quote.id,
            reference: name,
            confirmedQuantity: source.qty,
            remainingQuantity: source.qty,
            confirmedAt: now,
            readyAt: hours(source.leadHours),
            expiresAt: hours(12),
          },
        });
        source.id = commitment.id;
      } else {
        const warehouse = await tx.warehouse.create({
          data: {
            companyId,
            projectId: project.id,
            name: name + ' ' + source.key,
            warehouseType: 'PROJECT',
          },
        });
        const location = await tx.inventoryLocation.create({
          data: { companyId, warehouseId: warehouse.id },
        });
        origin = await tx.fulfillmentLocation.create({
          data: {
            ...pointData(source.point),
            warehouseId: warehouse.id,
            inventoryLocationId: location.id,
          },
        });
        const batch = await tx.materialBatch.create({
          data: { materialId: material.id, batchCode: name + ' ' + source.key },
        });
        const stock = await tx.inventoryStock.create({
          data: {
            batchId: batch.id,
            locationId: location.id,
            usableQuantity: source.qty,
          },
        });
        source.id = stock.id;
      }
      await tx.fulfillmentRate.create({
        data: {
          companyId,
          materialId: material.id,
          originId: origin.id,
          destinationId: dest.id,
          vehicleProfile: 'driving',
          currencyCode: 'SAR',
          capacityQuantity: source.qty,
          fixedChargePerTrip: source.fixed,
          chargePerKilometer: source.perKm,
          handlingPerUnit: 0,
          deliveryChargePerTrip: 0,
          handlingSeconds: 60,
          effectiveFrom: now,
          effectiveUntil: hours(12),
          approvedAt: now,
          approvedById: user.id,
        },
      });
    }

    const stocks = supply.filter((source) => source.price === undefined);
    for (const scenario of scenarios) {
      const request = await tx.materialRequest.create({
        data: {
          companyId,
          projectId: project.id,
          siteId: site.id,
          requestedById: user.id,
          status: 'SUBMITTED',
          priority: 'NORMAL',
        },
      });
      const item = await tx.materialRequestItem.create({
        data: {
          requestId: request.id,
          materialId: material.id,
          requestedQuantity: scenario.quantity,
          unit: 'kg',
        },
      });
      scenario.itemId = item.id;
      const transferCoverage = Math.min(scenario.quantity, 8);
      const result = await tx.matchResult.create({
        data: {
          requestItemId: item.id,
          algorithmVersion: 'synthetic-feature5-smoke',
          status:
            transferCoverage === scenario.quantity
              ? 'FULL_MATCH'
              : 'PARTIAL_MATCH',
          requestedQuantity: scenario.quantity,
          proposedCoveredQuantity: transferCoverage,
          remainingQuantity: scenario.quantity - transferCoverage,
          executedAt: now,
          expiresAt: hours(12),
        },
      });
      let remaining = transferCoverage;
      for (const [index, source] of stocks.entries()) {
        const proposedQuantity = Math.min(source.qty, remaining);
        remaining -= proposedQuantity;
        await tx.matchCandidate.create({
          data: {
            matchResultId: result.id,
            inventoryStockId: source.id,
            eligibleQuantity: source.qty,
            proposedQuantity,
            rank: index + 1,
            matchScore: 100,
          },
        });
      }
    }
  });

  const snapshot = async () => {
    const stocks = await db.inventoryStock.findMany({
      where: { id: { in: supply.filter((s) => !s.price).map((s) => s.id) } },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        usableQuantity: true,
        quarantinedQuantity: true,
        damagedQuantity: true,
      },
    });
    const commitments = await db.supplierQuantityCommitment.findMany({
      where: { id: { in: supply.filter((s) => s.price).map((s) => s.id) } },
      orderBy: { id: 'asc' },
      select: { id: true, confirmedQuantity: true, remainingQuantity: true },
    });
    const reservations = await db.reservation.findMany({
      where: {
        OR: [
          { requestItemId: { in: scenarios.map((s) => s.itemId) } },
          { inventoryStockId: { in: stocks.map((stock) => stock.id) } },
        ],
      },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        requestItemId: true,
        inventoryStockId: true,
        quantity: true,
        status: true,
      },
    });
    return JSON.stringify({ stocks, commitments, reservations });
  };
  const login = await request('/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert(typeof login.accessToken === 'string', 'No access token returned');
  const headers = {
    Authorization: 'Bearer ' + login.accessToken,
    'Content-Type': 'application/json',
  };
  for (const scenario of scenarios) {
    const before = await snapshot();
    try {
      const path =
        '/material-request-items/' + scenario.itemId + '/optimization-runs';
      const result = await request(path, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          currencyCode: 'SAR',
          deadline: scenario.deadline.toISOString(),
        }),
      });
      const saved = await request(path + '/' + result.runId, { headers });
      assert.equal(result.recommendedCategory, scenario.expected);
      assert.equal(result.mapCandidates.length, supply.length);
      assert.deepEqual(saved.mapCandidates, result.mapCandidates);
      assert.deepEqual(saved.plans, result.plans);
      assert.deepEqual(result.destination, destination);
      const plan = result.plans.find(
        (candidate) => candidate.category === scenario.expected,
      );
      if (scenario.expected) assert.equal(plan?.remaining, '0');
      else
        assert(
          result.plans.some(
            (candidate) =>
              candidate.category === 'PARTIAL' && candidate.remaining === '1',
          ),
        );
      for (const alternative of result.plans) {
        let total = decimal(0);
        let quantity = decimal(0);
        for (const shipment of alternative.shipments) {
          const source = supply.find((value) => value.id === shipment.sourceId);
          assert(source);
          assert.deepEqual(shipment.origin, source.point);
          assert(hasGeometry(shipment.route.geometry));
          assert.equal(shipment.route.distanceMeters, source.route.distance);
          assert.equal(shipment.route.durationSeconds, source.route.duration);
          const transport = decimal(source.perKm)
            .times(shipment.route.distanceMeters)
            .div(1000)
            .plus(source.fixed)
            .times(shipment.trips);
          const purchase = decimal(source.price ?? 0).times(shipment.quantity);
          assert(
            transport.eq(shipment.costs.transport) &&
              purchase.eq(shipment.costs.purchase),
          );
          assert(
            decimal(shipment.costs.handling).isZero() &&
              decimal(shipment.costs.delivery).isZero(),
          );
          assert(decimal(shipment.quantity).lte(source.qty));
          assert(Date.parse(shipment.arrival) <= +scenario.deadline);
          total = total.plus(transport).plus(purchase);
          quantity = quantity.plus(shipment.quantity);
        }
        assert(
          total.eq(alternative.totalCost) && quantity.eq(alternative.quantity),
        );
        assert(quantity.plus(alternative.remaining).eq(scenario.quantity));
      }
      const reportedPlan =
        plan ??
        result.plans.find((candidate) => candidate.category === 'PARTIAL');
      console.log(
        scenario.name +
          ': ' +
          result.outcome +
          ', winner=' +
          (result.recommendedCategory ?? 'none') +
          (reportedPlan
            ? ', cost=' +
              reportedPlan.totalCost +
              ' SAR, covered=' +
              reportedPlan.quantity +
              ' kg, remaining=' +
              reportedPlan.remaining +
              ' kg'
            : ''),
      );
    } finally {
      assert.equal(
        await snapshot(),
        before,
        scenario.name + ': optimization changed supply or reservations',
      );
    }
  }
  console.log(
    'Synthetic smoke passed; stock, supplier commitments, and reservations unchanged.',
  );
}

try {
  await main();
} catch (error) {
  // Prisma errors can contain connection details. Print only assertion messages or a generic error type.
  console.error(
    error.code === 'ERR_ASSERTION'
      ? error.message
      : 'Smoke failed (' + error.name + '). Inspect the isolated service logs.',
  );
  process.exitCode = 1;
} finally {
  await app?.close();
  await db.$disconnect();
}
