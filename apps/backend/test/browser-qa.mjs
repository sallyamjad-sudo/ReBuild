import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { mkdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { hash } from 'argon2';
import { PrismaPg } from '@prisma/adapter-pg';
import { chromium } from 'playwright';
import { PrismaClient } from '../dist/generated/prisma/client.js';

const backend = resolve(fileURLToPath(new URL('../', import.meta.url)));
const web = resolve(backend, '../web');
const database = process.env.REBUILD_QA_DATABASE_NAME;
const role = process.env.REBUILD_QA_DATABASE_ROLE;
const port = process.env.REBUILD_QA_DATABASE_PORT;
const container = process.env.REBUILD_QA_CONTAINER;
const raw = process.env.REBUILD_QA_DATABASE_URL;
if (
  process.env.RUN_BROWSER_QA !== '1' ||
  database !== 'rebuild_qa_v2_browser' ||
  role !== 'rebuild_qa_app' ||
  !/^\d{2,5}$/.test(port ?? '') ||
  Number(port) < 1024 ||
  Number(port) > 65535 ||
  !/^rebuild-qa-v2-[a-f0-9]{12}$/.test(container ?? '') ||
  !raw ||
  process.env.DATABASE_URL !== raw
)
  throw new Error(
    'Browser QA requires an explicitly configured isolated PostgreSQL QA target',
  );
const parsed = new URL(raw);
if (
  parsed.protocol !== 'postgresql:' ||
  parsed.hostname !== '127.0.0.1' ||
  parsed.port !== port ||
  parsed.pathname !== `/${database}` ||
  decodeURIComponent(parsed.username) !== role ||
  !parsed.password
)
  throw new Error(
    'Browser QA database URL does not match the allowlisted target',
  );
const metadataFormat =
  '{{.Name}}|{{.Config.Image}}|{{.State.Status}}|{{range $p,$bindings := .NetworkSettings.Ports}}{{range $bindings}}{{.HostIp}}:{{.HostPort}}->{{$p}};{{end}}{{end}}|{{range .Mounts}}{{.Name}};{{end}}';
let metadata;
try {
  metadata = execFileSync(
    'docker',
    ['inspect', '--format', metadataFormat, container],
    { encoding: 'utf8', windowsHide: true },
  ).trim();
} catch {
  throw new Error(
    'Could not verify the isolated PostgreSQL container for browser QA',
  );
}
const [containerName, image, status, ports, mounts] = metadata
  .replace(/^\//, '')
  .split('|');
if (
  containerName !== container ||
  image !== 'postgres:17' ||
  status !== 'running' ||
  ports !== `127.0.0.1:${port}->5432/tcp;` ||
  mounts !== `${container}-data;`
)
  throw new Error(
    'Browser QA PostgreSQL container identity, loopback binding, or volume mismatch',
  );

const db = new PrismaClient({
  adapter: new PrismaPg({ connectionString: raw }),
});
const prefix = 'SYNTHETIC-BROWSER-' + randomUUID().slice(0, 8);
const email = `${prefix.toLowerCase()}@example.invalid`;
const password = randomUUID() + randomUUID();
const projectName = `${prefix} project`;
const appPort = '4310';
const webPort = '4311';
const appUrl = `http://127.0.0.1:${appPort}`;
const webUrl = `http://127.0.0.1:${webPort}`;
const artifacts = resolve(backend, '../../.qa-artifacts/browser');
const children = [];
function syntheticPng() {
  function chunk(type, content) {
    const bytes = Buffer.alloc(content.length + 12);
    bytes.writeUInt32BE(content.length);
    bytes.write(type, 4, 'ascii');
    content.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('tEXt', Buffer.from('Comment\\0Synthetic browser QA evidence')),
    chunk('IDAT', deflateSync(Buffer.from([0, 90, 120, 130]))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const routing = createServer((req, res) => {
  if (!req.url.startsWith('/route/v1/synthetic-truck/'))
    return res.writeHead(404).end();
  res.setHeader('Content-Type', 'application/json');
  res.end(
    JSON.stringify({
      code: 'Ok',
      routes: [
        {
          distance: 2500,
          duration: 300,
          geometry: {
            type: 'LineString',
            coordinates: [
              [46.71, 24.71],
              [46.7, 24.7],
            ],
          },
        },
      ],
    }),
  );
});
let browser;
let context;
let traceStarted = false;
let traceStopped = false;

async function waitFor(url, label) {
  for (let attempt = 0; attempt < 80; attempt++) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // The child process may still be starting.
    }
    await delay(250);
  }
  throw new Error(`${label} did not become ready`);
}

function start(command, args, cwd, env) {
  const child = spawn(command, args, {
    cwd,
    env,
    stdio: 'ignore',
    windowsHide: true,
  });
  children.push(child);
  return child;
}

try {
  const [identity] = await db.$queryRaw`SELECT current_database() AS database,
    current_user AS role,
    (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS is_superuser,
    (SELECT rolcreatedb FROM pg_roles WHERE rolname = current_user) AS can_create_db,
    (SELECT rolcreaterole FROM pg_roles WHERE rolname = current_user) AS can_create_role`;
  assert.equal(identity.database, database);
  assert.equal(identity.role, role);
  assert.equal(identity.is_superuser, false);
  assert.equal(identity.can_create_db, false);
  assert.equal(identity.can_create_role, false);

  const company = await db.company.create({
    data: { name: prefix, status: 'ACTIVE' },
  });
  const user = await db.user.create({
    data: {
      email,
      passwordHash: await hash(password),
      firstName: 'Browser',
      lastName: 'QA',
      status: 'ACTIVE',
    },
  });
  const member = await db.companyMember.create({
    data: { companyId: company.id, userId: user.id, status: 'ACTIVE' },
  });
  const roleRow = await db.role.create({
    data: { companyId: company.id, name: prefix, code: prefix },
  });
  for (const [code, resource, action] of [
    ['projects.read', 'projects', 'read'],
    ['projects.sites.read', 'projects.sites', 'read'],
    ['analytics.read', 'analytics', 'read'],
    ['predictive-analytics.read', 'predictive-analytics', 'read'],
    ['surplus_shortage.create', 'surplus_shortage', 'create'],
    ['boq.read', 'boq', 'read'],
    ['boq.write', 'boq', 'write'],
    ['boq.approve', 'boq', 'approve'],
    ['procurement.read', 'procurement', 'read'],
    ['documents.read', 'documents', 'read'],
    ['documents.write', 'documents', 'write'],
    ['damage.read', 'damage', 'read'],
    ['damage.report', 'damage', 'report'],
    ['damage.assess', 'damage', 'assess'],
    ['damage.evidence', 'damage', 'evidence'],
    ['damage.propose', 'damage', 'propose'],
    ['damage.recovery.verify', 'damage', 'recovery.verify'],
    ['damage.recovery.complete', 'damage', 'recovery.complete'],
    ['damage.waste.complete', 'damage', 'waste.complete'],
    ...[
      'material_requests.read',
      'material_requests.create',
      'material_requests.update',
      'material_requests.submit',
      'material_matching.read',
      'material_matching.run',
      'material_matching.confirm',
      'optimization.run',
      'optimization.read',
      'traceability.read',
      'procurement.order',
      'procurement.issue',
      'procurement.receive',
      'inventory_stock.create',
      'stock_movement.create',
    ].map((code) => [code, ...code.split('.')]),
    ['procurement.write', 'procurement', 'write'],
  ]) {
    const permission = await db.permission.upsert({
      where: { code },
      update: {},
      create: { code, resource, action },
    });
    await db.rolePermission.create({
      data: { roleId: roleRow.id, permissionId: permission.id },
    });
  }
  await db.roleAssignment.create({
    data: {
      companyMemberId: member.id,
      roleId: roleRow.id,
      scopeType: 'COMPANY',
      assignedAt: new Date(),
      assignedById: user.id,
    },
  });
  const project = await db.project.create({
    data: {
      companyId: company.id,
      code: prefix,
      name: projectName,
      status: 'ACTIVE',
    },
  });
  const foreignCompany = await db.company.create({
    data: { name: `${prefix} foreign`, status: 'ACTIVE' },
  });
  const foreignProject = await db.project.create({
    data: {
      companyId: foreignCompany.id,
      code: `${prefix}-FOREIGN`,
      name: `${prefix} foreign project`,
      status: 'ACTIVE',
    },
  });
  const siteName = `${prefix} site`;
  const site = await db.site.create({
    data: {
      projectId: project.id,
      name: siteName,
      latitude: 24.7,
      longitude: 46.7,
      status: 'ACTIVE',
    },
  });
  const inventoryLocation = await db.inventoryLocation.create({
    data: { companyId: company.id, siteId: site.id },
  });
  const category = await db.materialCategory.create({
    data: { name: `${prefix} category`, code: `${prefix}-CAT` },
  });
  const material = await db.material.create({
    data: {
      categoryId: category.id,
      name: `${prefix} material`,
      code: `${prefix}-MAT`,
      baseUnit: 'kg',
    },
  });
  const boqMaterial = await db.material.create({
    data: {
      categoryId: category.id,
      name: `${prefix} BOQ material`,
      code: `${prefix}-BOQ-MAT`,
      baseUnit: 'kg',
    },
  });
  const batch = await db.materialBatch.create({
    data: { materialId: material.id, batchCode: `${prefix}-BATCH` },
  });
  await db.inventoryStock.create({
    data: {
      batchId: batch.id,
      locationId: inventoryLocation.id,
      usableQuantity: '3.250',
      damagedQuantity: '0',
      quarantinedQuantity: '0',
    },
  });
  const damageBatch = await db.materialBatch.create({
    data: {
      materialId: material.id,
      ownerCompanyId: company.id,
      batchCode: `${prefix}-DAMAGE-BATCH`,
    },
  });
  const damageStock = await db.inventoryStock.create({
    data: {
      batchId: damageBatch.id,
      locationId: inventoryLocation.id,
      usableQuantity: '20',
      damagedQuantity: '0',
      quarantinedQuantity: '0',
    },
  });
  await db.stockMovement.create({
    data: {
      batchId: damageBatch.id,
      destinationLocationId: inventoryLocation.id,
      movementType: 'RECEIPT',
      condition: 'usable',
      quantity: '20',
      performedById: user.id,
      referenceId: damageStock.id,
      reason: 'Synthetic browser QA opening balance',
    },
  });
  await db.materialDemand.create({
    data: {
      companyId: company.id,
      projectId: project.id,
      siteId: site.id,
      materialId: material.id,
      requiredQuantity: '7.125',
      fulfilledQuantity: '0',
      requiredByDate: new Date('2026-12-27T00:00:00Z'),
      source: 'MANUAL',
      status: 'OPEN',
    },
  });
  const approverEmail = `${prefix.toLowerCase()}-approver@example.invalid`;
  const approverPassword = randomUUID() + randomUUID();
  const approver = await db.user.create({
    data: {
      email: approverEmail,
      passwordHash: await hash(approverPassword),
      firstName: 'Browser',
      lastName: 'Approver',
      status: 'ACTIVE',
    },
  });
  const approverMember = await db.companyMember.create({
    data: { companyId: company.id, userId: approver.id, status: 'ACTIVE' },
  });
  const approverRole = await db.role.create({
    data: {
      companyId: company.id,
      name: `${prefix} approver`,
      code: `${prefix}-approver`,
    },
  });
  for (const [code, resource, action] of [
    ['projects.read', 'projects', 'read'],
    ['approval.request.read', 'approval', 'read'],
    ['approval.request.decide', 'approval', 'decide'],
    ['approval.damage_disposal.approve', 'approval', 'damage_disposal.approve'],
    ['damage.read', 'damage', 'read'],
    ['damage.recovery.approve', 'damage', 'recovery.approve'],
    ['procurement.read', 'procurement', 'read'],
    ['procurement.approve', 'procurement', 'approve'],
  ]) {
    const permission = await db.permission.upsert({
      where: { code },
      update: {},
      create: { code, resource, action },
    });
    await db.rolePermission.create({
      data: { roleId: approverRole.id, permissionId: permission.id },
    });
  }
  await db.roleAssignment.create({
    data: {
      companyMemberId: approverMember.id,
      roleId: approverRole.id,
      scopeType: 'COMPANY',
      assignedAt: new Date(),
      assignedById: user.id,
    },
  });
  const technicianEmail = `${prefix.toLowerCase()}-technician@example.invalid`;
  const technicianPassword = randomUUID() + randomUUID();
  const technician = await db.user.create({
    data: {
      email: technicianEmail,
      passwordHash: await hash(technicianPassword),
      firstName: 'Browser',
      lastName: 'Technician',
      status: 'ACTIVE',
    },
  });
  const technicianMember = await db.companyMember.create({
    data: { companyId: company.id, userId: technician.id, status: 'ACTIVE' },
  });
  const technicianRole = await db.role.create({
    data: {
      companyId: company.id,
      name: `${prefix} technician`,
      code: `${prefix}-technician`,
    },
  });
  for (const [code, resource, action] of [
    ['damage.read', 'damage', 'read'],
    ['damage.assess', 'damage', 'assess'],
    ['damage.evidence', 'damage', 'evidence'],
    ['damage.recovery.verify', 'damage', 'recovery.verify'],
  ]) {
    const permission = await db.permission.upsert({
      where: { code },
      update: {},
      create: { code, resource, action },
    });
    await db.rolePermission.create({
      data: { roleId: technicianRole.id, permissionId: permission.id },
    });
  }
  await db.roleAssignment.create({
    data: {
      companyMemberId: technicianMember.id,
      roleId: technicianRole.id,
      scopeType: 'COMPANY',
      assignedAt: new Date(),
      assignedById: user.id,
    },
  });
  const disposalApproval = await db.permission.findUniqueOrThrow({
    where: { code: 'approval.damage_disposal.approve' },
  });
  await db.approvalWorkflow.create({
    data: {
      companyId: company.id,
      name: `${prefix} synthetic disposal authorization`,
      operationType: 'DAMAGE_DISPOSAL',
      isActive: true,
      approvalSteps: {
        create: {
          stepOrder: 1,
          name: 'Independent synthetic disposal review',
          minimumApprovals: 1,
          isRequired: true,
          requiredPermissionId: disposalApproval.id,
        },
      },
    },
  });

  const chrome = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ].find(existsSync);
  await new Promise((resolve) => routing.listen(0, '127.0.0.1', resolve));
  const childEnv = {
    OPTIMIZATION_OSRM_URL: 'http://127.0.0.1:' + routing.address().port,
    OPTIMIZATION_OSRM_PROFILE: 'synthetic-truck',
    ...process.env,
    DATABASE_URL: raw,
    JWT_SECRET: process.env.JWT_SECRET,
    HOST: '127.0.0.1',
    PORT: appPort,
  };
  start(process.execPath, ['dist/main.js'], backend, childEnv);
  start(
    process.execPath,
    [
      'node_modules/vite/bin/vite.js',
      '--host',
      '127.0.0.1',
      '--port',
      webPort,
      '--strictPort',
    ],
    web,
    {
      ...process.env,
      VITE_API_PROXY_TARGET: appUrl,
    },
  );
  await waitFor(`${appUrl}/health/db`, 'NestJS backend');
  await waitFor(webUrl, 'Vite frontend');

  await mkdir(artifacts, { recursive: true });
  browser = await chromium.launch({
    ...(chrome ? { executablePath: chrome } : {}),
    headless: true,
  });
  context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    acceptDownloads: true,
  });
  await context.tracing.start({
    screenshots: true,
    snapshots: true,
    sources: true,
  });
  traceStarted = true;
  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  page.on('console', (message) => {
    if (
      message.type() === 'error' &&
      !message.text().startsWith('Failed to load resource:')
    )
      consoleErrors.push(message.text());
  });
  async function authenticatedRequest(path, options = {}) {
    const token = await page.evaluate(
      () =>
        JSON.parse(sessionStorage.getItem('rebuild.projectSession'))
          .accessToken,
    );
    return context.request.fetch(webUrl + '/api' + path, {
      ...options,
      headers: { Authorization: 'Bearer ' + token },
    });
  }
  const requestFailures = [];
  const badResponses = [];
  const observedRequests = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('requestfailed', (request) => {
    const failure = request.failure()?.errorText ?? 'unknown';
    // Route changes intentionally abort in-flight workspace queries from the previous page.
    if (failure !== 'net::ERR_ABORTED')
      requestFailures.push(
        `${request.method()} ${new URL(request.url()).pathname}: ${failure}`,
      );
  });
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname;
    const expectedCrossCompanyDenial =
      path.includes('/api/projects/') &&
      path.endsWith(`/projects/${foreignProject.id}`) &&
      [403, 404].includes(response.status());
    if (
      response.status() >= 400 &&
      !(response.status() === 401 && path.endsWith('/auth/login')) &&
      !expectedCrossCompanyDenial
    )
      badResponses.push(`${response.status()} ${path}`);
  });
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.includes('/surplus-shortage/'))
      observedRequests.push(`${request.method()} ${path}`);
  });

  await page.goto(webUrl, { waitUntil: 'networkidle' });
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('incorrect synthetic password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('alert').getByText('Invalid credentials').waitFor();

  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Projects' }).waitFor();
  await page.getByRole('link', { name: projectName }).click();
  await page.getByRole('heading', { name: projectName }).waitFor();
  await page.getByRole('button', { name: 'Sites' }).click();
  await page.getByText(siteName, { exact: true }).waitFor();
  await page.screenshot({
    path: join(artifacts, 'desktop-project-sites.png'),
    fullPage: true,
  });

  // Long operation menus must scroll within their own container on phones.
  await page.setViewportSize({ width: 390, height: 844 });
  for (const name of ['Transfer vs purchase', 'BOQ & procurement']) {
    await page.getByRole('link', { name, exact: true }).click();
    await page.getByRole('heading', { name, exact: true }).waitFor();
    await page.getByRole('navigation', { name: 'Operations' }).waitFor();
    const width = await page.evaluate(async () => {
      await document.fonts.ready;
      return document.documentElement.scrollWidth;
    });
    const clipped = await page
      .locator('.planning nav button')
      .evaluateAll((buttons) =>
        buttons
          .filter((button) => button.scrollWidth > button.clientWidth + 1)
          .map((button) => button.textContent),
      );
    assert.deepEqual(
      clipped,
      [],
      name + ' operation labels should fit their buttons',
    );
    assert(
      width <= 391,
      name + ' overflows the 390px viewport at ' + width + 'px',
    );
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole('link', { name: 'Analytics & sustainability' }).click();
  await page
    .getByRole('heading', { name: 'Analytics & sustainability' })
    .waitFor();
  await page.getByLabel(/^Project/).selectOption(project.id);
  await page.getByRole('button', { name: 'Load overview' }).click();
  await page.getByRole('heading', { name: 'Result' }).waitFor();
  await page.getByRole('link', { name: 'BOQ & procurement' }).click();
  await page.getByRole('heading', { name: 'BOQ & procurement' }).waitFor();
  await page.getByLabel(/^Project/).selectOption(project.id);
  await page.getByRole('button', { name: 'Create BOQ', exact: true }).click();
  await page.getByLabel('Code', { exact: true }).fill(`${prefix}-BOQ`);
  await page.getByLabel('Title').fill(`${prefix} browser BOQ`);
  await page.getByLabel('Item Code').fill('MAT-001');
  await page.getByLabel('Material Id').selectOption(boqMaterial.id);
  await page.getByLabel('Description').fill('Synthetic browser demand');
  await page.getByLabel('Unit', { exact: true }).fill('kg');
  await page.getByLabel('Quantity').fill('5.500');
  page.once('dialog', (dialog) => dialog.accept());
  await page
    .locator('form')
    .last()
    .getByRole('button', { name: 'Create BOQ', exact: true })
    .click();
  await page.getByRole('heading', { name: 'Result' }).waitFor();
  const draftBoq = await db.bOQ.findFirstOrThrow({
    where: { projectId: project.id, code: `${prefix}-BOQ` },
  });
  assert.equal(draftBoq.status, 'DRAFT');
  await page.getByRole('button', { name: 'Approve BOQ', exact: true }).click();
  await page.getByLabel('Boq Id').selectOption(draftBoq.id);
  page.once('dialog', (dialog) => dialog.accept());
  await page
    .locator('form')
    .last()
    .getByRole('button', { name: 'Approve BOQ', exact: true })
    .click();
  await page.getByRole('heading', { name: 'Result' }).waitFor();
  const approvedBoq = await db.bOQ.findFirstOrThrow({
    where: { id: draftBoq.id },
    include: { bOQItems: { include: { demand: true } } },
  });
  assert.equal(approvedBoq.status, 'APPROVED');
  assert.equal(
    approvedBoq.bOQItems[0]?.demand?.requiredQuantity.toFixed(3),
    '5.500',
  );

  const documentPdf = Buffer.from(
    '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n',
  );
  const documentPath =
    '/projects/' + project.id + '/documents/boqs/' + approvedBoq.id;
  await page.getByRole('button', { name: 'Attach document', exact: true }).first().click();
  const documentForm = page.locator('form').last();
  await documentForm.locator('select[name="target"]').selectOption('boqs');
  await documentForm.locator('select[name="targetId"]').selectOption(approvedBoq.id);
  await documentForm.locator('input[name="file"]').setInputFiles({
    name: 'synthetic-boq.pdf',
    mimeType: 'application/pdf',
    buffer: documentPdf,
  });
  const documentUploadResponse = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api' + documentPath,
  );
  page.once('dialog', (dialog) => dialog.accept());
  await documentForm
    .getByRole('button', { name: 'Attach document', exact: true })
    .click();
  const documentUpload = await documentUploadResponse;
  assert.equal(documentUpload.status(), 201);
  const documentMetadata = await documentUpload.json();
  assert.equal(documentMetadata.originalFileName, 'synthetic-boq.pdf');
  assert.equal('storageKey' in documentMetadata, false);
  assert.equal('content' in documentMetadata, false);
  const storedDocument = await db.documentRecord.findUniqueOrThrow({
    where: { id: documentMetadata.id },
  });
  assert.equal(storedDocument.boqId, approvedBoq.id);
  assert.deepEqual(Buffer.from(storedDocument.content), documentPdf);
  assert.equal(
    await db.auditLog.count({
      where: {
        action: 'document.upload',
        entityType: 'DocumentRecord',
        entityId: documentMetadata.id,
      },
    }),
    1,
  );

  await page.getByRole('button', { name: 'Attach document', exact: true }).first().click();
  const invalidDocumentForm = page.locator('form').last();
  await invalidDocumentForm.locator('select[name="target"]').selectOption('boqs');
  await invalidDocumentForm.locator('select[name="targetId"]').selectOption(approvedBoq.id);
  await invalidDocumentForm.locator('input[name="file"]').setInputFiles({
    name: 'synthetic-invalid.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('not a PDF'),
  });
  const invalidDocumentResponse = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api' + documentPath,
  );
  page.once('dialog', (dialog) => dialog.accept());
  await invalidDocumentForm
    .getByRole('button', { name: 'Attach document', exact: true })
    .click();
  const invalidDocument = await invalidDocumentResponse;
  assert.equal(invalidDocument.status(), 400);
  assert.equal(
    badResponses.pop(),
    '400 ' + new URL(invalidDocument.url()).pathname,
  );
  await page
    .getByRole('alert')
    .filter({ hasText: 'Provide a PDF' })
    .waitFor();
  assert.equal(
    await db.documentRecord.count({ where: { boqId: approvedBoq.id } }),
    1,
  );

  await page.getByRole('button', { name: 'Documents', exact: true }).first().click();
  const listDocumentsForm = page.locator('form').last();
  await listDocumentsForm.locator('select[name="target"]').selectOption('boqs');
  await listDocumentsForm.locator('select[name="targetId"]').selectOption(approvedBoq.id);
  await listDocumentsForm.getByRole('button', { name: 'Load Documents', exact: true }).click();
  await page.getByRole('heading', { name: 'Result' }).waitFor();
  assert.match(await page.locator('body').innerText(), /synthetic-boq\.pdf/);

  await page.getByRole('button', { name: 'Download', exact: true }).first().click();
  const downloadForm = page.locator('form').last();
  await downloadForm.locator('select[name="target"]').selectOption('boqs');
  await downloadForm.locator('select[name="targetId"]').selectOption(approvedBoq.id);
  await page.waitForFunction(
    (id) =>
      [...document.querySelectorAll('select[name="documentId"] option')].some(
        (option) => option.value === id,
      ),
    documentMetadata.id,
  );
  await downloadForm.locator('select[name="documentId"]').selectOption(documentMetadata.id);
  const downloadedFile = page.waitForEvent('download');
  await downloadForm
    .getByRole('button', { name: 'Load Download', exact: true })
    .click();
  const download = await downloadedFile;
  assert.deepEqual(await readFile(await download.path()), documentPdf);
  assert.equal(
    download.suggestedFilename(),
    'document-' + documentMetadata.id + '.pdf',
  );
  await page.getByText('Download started').waitFor();

  const crossProjectDocument = await authenticatedRequest(
    '/projects/' + foreignProject.id + '/documents/boqs/' + approvedBoq.id,
  );
  assert([403, 404].includes(crossProjectDocument.status()));
  const approverPage = await context.newPage();
  await approverPage.goto(webUrl);
  await approverPage.getByLabel('Email').fill(approverEmail);
  await approverPage.getByLabel('Password').fill(approverPassword);
  await approverPage.getByRole('button', { name: 'Sign in' }).click();
  await approverPage.getByRole('button', { name: 'Sign out' }).waitFor();
  const approverLoginResponse = await context.request.post(
    webUrl + '/api/auth/login',
    { data: { email: approverEmail, password: approverPassword } },
  );
  assert(approverLoginResponse.ok());
  const approverLogin = await approverLoginResponse.json();
  assert.equal(typeof approverLogin.accessToken, 'string');
  const unauthorizedDocument = await context.request.get(
    webUrl + '/api' + documentPath,
    { headers: { Authorization: 'Bearer ' + approverLogin.accessToken } },
  );
  assert.equal(unauthorizedDocument.status(), 403);

  await page.goto(webUrl + '/damage-waste');
  await page.getByRole('heading', { name: 'Damage & Waste' }).waitFor();
  const damageExcessiveResponse = await authenticatedRequest('/damage-waste/reports', {
    method: 'POST',
    data: {
      stockId: damageStock.id,
      quantity: '21',
      source: 'USABLE',
      reason: 'STORAGE_DAMAGE',
      description: 'Synthetic over-quantity rejection check',
      requestKey: randomUUID(),
    },
  });
  assert.equal(damageExcessiveResponse.status(), 409);
  await page.getByRole('button', { name: 'Report damage' }).click();
  await page.getByLabel('Project and location').selectOption(inventoryLocation.id);
  await page.getByLabel('Material and batch').selectOption(damageStock.id);
  await page.getByLabel(/Affected quantity/).fill('5');
  await page.getByLabel('Damage reason').selectOption('STORAGE_DAMAGE');
  await page
    .getByLabel('Description')
    .last()
    .fill('Synthetic browser acceptance: five kilograms with storage damage');
  await page.locator('.dw-create input[type="file"]').setInputFiles({
    name: 'synthetic-initial-damage.png',
    mimeType: 'image/png',
    buffer: syntheticPng(),
  });
  await page.locator('.dw-create input[type="checkbox"][required]').check();
  const damageReportResponsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/damage-waste/reports',
  );
  await page
    .getByRole('button', { name: 'Review and submit report' })
    .click();
  const damageReportResponse = await damageReportResponsePromise;
  assert.equal(damageReportResponse.status(), 201);
  const damageReport = await damageReportResponse.json();
  await page.waitForURL(new RegExp('/damage-waste/' + damageReport.id + '$'));
  assert.equal(damageReport.reportedQuantity, '5');
  assert.deepEqual(
    [
      (await db.inventoryStock.findUniqueOrThrow({ where: { id: damageStock.id } })).usableQuantity.toString(),
      (await db.inventoryStock.findUniqueOrThrow({ where: { id: damageStock.id } })).quarantinedQuantity.toString(),
    ],
    ['15', '5'],
  );

  const damageTechnicianPage = await context.newPage();
  await damageTechnicianPage.goto(webUrl);
  await damageTechnicianPage.getByLabel('Email').fill(technicianEmail);
  await damageTechnicianPage.getByLabel('Password').fill(technicianPassword);
  await damageTechnicianPage.getByRole('button', { name: 'Sign in' }).click();
  await damageTechnicianPage.getByRole('button', { name: 'Sign out' }).waitFor();
  await damageTechnicianPage.goto(webUrl + '/damage-waste/' + damageReport.id);
  await damageTechnicianPage
    .getByRole('heading', { name: material.name })
    .waitFor();
  const damageInspectionResponsePromise = damageTechnicianPage.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname.endsWith('/actions') &&
      response.request().postDataJSON()?.action === 'START_INSPECTION',
  );
  await damageTechnicianPage
    .getByRole('button', { name: 'Start inspection' })
    .click();
  assert.equal((await damageInspectionResponsePromise).status(), 201);
  await damageTechnicianPage
    .getByText('Add a technical assessment', { exact: true })
    .click();
  const damageAssessmentForm = damageTechnicianPage
    .locator('form.dw-form')
    .filter({ has: damageTechnicianPage.getByRole('button', { name: 'Record assessment' }) });
  await damageAssessmentForm.getByLabel(/Assessed quantity/).fill('5');
  await damageAssessmentForm
    .getByLabel('Technical findings')
    .fill('Synthetic visual inspection confirms repairable stock and a two kilogram waste portion.');
  await damageAssessmentForm
    .getByLabel('Recommendations and verification instructions')
    .fill('Repair three kilograms; document and dispose of the remaining two.');
  await damageAssessmentForm.locator('input[name="operations"][value="REPAIR"]').check();
  await damageAssessmentForm.locator('input[name="operations"][value="DISPOSAL"]').check();
  await damageAssessmentForm.locator('input[name="reuseCleared"]').check();
  const damageAssessmentResponsePromise = damageTechnicianPage.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname.endsWith('/actions') &&
      response.request().postDataJSON()?.action === 'ASSESS',
  );
  await damageAssessmentForm
    .getByRole('button', { name: 'Record assessment' })
    .click();
  const damageAssessmentResponse = await damageAssessmentResponsePromise;
  assert.equal(damageAssessmentResponse.status(), 201);
  const damageAssessedCase = await damageAssessmentResponse.json();
  const damageAssessment = damageAssessedCase.assessments.find(
    (entry) => entry.condition === 'RECOVERABLE',
  );
  assert.equal(damageAssessment.available, '5');
  assert(damageAssessment.eligibleOptions.includes('REPAIR'));
  assert(damageAssessment.eligibleOptions.includes('DISPOSAL'));

  await page.goto(webUrl + '/damage-waste/' + damageReport.id);
  await page.getByText('Propose an outcome', { exact: true }).click();
  const damageRecoveryDrawer = page
    .locator('details.dw-form-drawer')
    .filter({ hasText: 'Propose an outcome' });
  const damageRecoveryForm = damageRecoveryDrawer.locator('form.dw-form');
  await damageRecoveryForm.getByLabel('Outcome').selectOption('REPAIR');
  await damageRecoveryForm.getByLabel(/Quantity/).fill('3');
  await damageRecoveryForm.getByLabel('Currency code').fill('ILS');
  await damageRecoveryForm.getByLabel('Estimated cost').fill('2.25');
  await damageRecoveryForm.getByLabel('Recovery notes').fill('Synthetic repair sample');
  const damageRecoveryProposalPromise = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname.endsWith('/actions') &&
      response.request().postDataJSON()?.action === 'PROPOSE_RECOVERY',
  );
  await damageRecoveryForm
    .getByRole('button', { name: 'Propose recovery' })
    .click();
  const damageRecoveryProposalResponse = await damageRecoveryProposalPromise;
  assert.equal(damageRecoveryProposalResponse.status(), 201);
  const damageRecoveryProposal = await damageRecoveryProposalResponse.json();
  const damageRecoveryId = damageRecoveryProposal.assessments
    .find((entry) => entry.id === damageAssessment.id)
    .materialRecoverys.at(-1).id;
  const damageMakerApprovalAttempt = await authenticatedRequest(
    '/damage-waste/reports/' + damageReport.id + '/actions',
    {
      method: 'POST',
      data: {
        action: 'APPROVE_RECOVERY',
        operationId: damageRecoveryId,
        requestKey: randomUUID(),
      },
    },
  );
  assert.equal(damageMakerApprovalAttempt.status(), 403);

  await approverPage.goto(webUrl + '/damage-waste/' + damageReport.id);
  await approverPage
    .getByRole('heading', { name: material.name })
    .waitFor();
  const damageRecoveryApprovalPromise = approverPage.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname.endsWith('/actions') &&
      response.request().postDataJSON()?.action === 'APPROVE_RECOVERY',
  );
  await approverPage
    .getByRole('button', { name: 'Approve recovery', exact: true })
    .click();
  assert.equal((await damageRecoveryApprovalPromise).status(), 201);

  await page.goto(webUrl + '/damage-waste/' + damageReport.id);
  const damageStartRecoveryPromise = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname.endsWith('/actions') &&
      response.request().postDataJSON()?.action === 'START_RECOVERY',
  );
  await page.getByRole('button', { name: 'Start recovery', exact: true }).click();
  assert.equal((await damageStartRecoveryPromise).status(), 201);
  async function uploadDamageEvidence(targetPage, stage, description) {
    const form = targetPage
      .locator('form.dw-evidence-form')
      .filter({ hasText: stage })
      .first();
    await form.locator('input[type="file"]').setInputFiles({
      name: 'synthetic-' + stage.toLowerCase().replaceAll(' ', '-') + '.png',
      mimeType: 'image/png',
      buffer: syntheticPng(),
    });
    await form.getByLabel('Description').fill(description);
    const responsePromise = targetPage.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname ===
          '/api/damage-waste/reports/' + damageReport.id + '/evidence',
    );
    await form.getByRole('button', { name: 'Upload photos' }).click();
    const response = await responsePromise;
    assert.equal(response.status(), 201);
    await form.getByRole('status').filter({ hasText: 'Evidence uploaded' }).waitFor();
  }
  await uploadDamageEvidence(
    page,
    'Before recovery evidence',
    'Synthetic before-repair QA evidence',
  );

  await damageTechnicianPage.goto(webUrl + '/damage-waste/' + damageReport.id);
  await uploadDamageEvidence(
    damageTechnicianPage,
    'Verification evidence',
    'Synthetic independent technician verification',
  );
  await damageTechnicianPage
    .getByRole('button', { name: 'Record verification' })
    .click();
  const verificationDialog = damageTechnicianPage.getByRole('dialog');
  await verificationDialog
    .getByLabel(/Successfully recovered/)
    .fill('3');
  await verificationDialog
    .getByLabel('Verification findings')
    .fill('Three kilograms passed the synthetic repair verification.');
  const damageVerificationPromise = damageTechnicianPage.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname.endsWith('/actions') &&
      response.request().postDataJSON()?.action === 'VERIFY_RECOVERY',
  );
  await verificationDialog
    .getByRole('button', { name: 'Confirm', exact: true })
    .click();
  assert.equal((await damageVerificationPromise).status(), 201);

  await page.goto(webUrl + '/damage-waste/' + damageReport.id);
  await uploadDamageEvidence(
    page,
    'After recovery evidence',
    'Synthetic post-repair QA evidence',
  );
  await page
    .getByRole('button', { name: 'Complete recovery', exact: true })
    .click();
  const recoveryCompletionDialog = page.getByRole('dialog');
  await recoveryCompletionDialog.getByLabel('Actual cost (ILS)').fill('2.25');
  await recoveryCompletionDialog
    .getByLabel('Completion details')
    .fill('Completed synthetic repair; three kilograms verified.');
  const damageCompletionRequestPromise = page.waitForRequest(
    (request) =>
      request.method() === 'POST' &&
      new URL(request.url()).pathname.endsWith('/actions') &&
      request.postDataJSON()?.action === 'COMPLETE_RECOVERY',
  );
  const damageRecoveryCompletionPromise = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname.endsWith('/actions') &&
      response.request().postDataJSON()?.action === 'COMPLETE_RECOVERY',
  );
  await recoveryCompletionDialog
    .getByRole('button', { name: 'Confirm', exact: true })
    .click();
  const damageCompletionRequest = await damageCompletionRequestPromise;
  const damageCompletionBody = damageCompletionRequest.postDataJSON();
  assert.equal((await damageRecoveryCompletionPromise).status(), 201);
  const damageRecoveryMovementCount = await db.stockMovement.count({
    where: { referenceId: damageRecoveryId },
  });
  assert(damageRecoveryMovementCount > 0);
  const damageRecoveryRetry = await authenticatedRequest(
    '/damage-waste/reports/' + damageReport.id + '/actions',
    { method: 'POST', data: damageCompletionBody },
  );
  assert.equal(damageRecoveryRetry.status(), 201);
  assert.equal(
    await db.stockMovement.count({
      where: { referenceId: damageRecoveryId },
    }),
    damageRecoveryMovementCount,
  );

  await page.goto(webUrl + '/damage-waste/' + damageReport.id);
  await page.getByText('Propose an outcome', { exact: true }).click();
  const damageWasteDrawer = page
    .locator('details.dw-form-drawer')
    .filter({ hasText: 'Propose an outcome' });
  const damageWasteForm = damageWasteDrawer.locator('form.dw-form');
  await damageWasteForm.getByLabel('Outcome').selectOption('DISPOSAL');
  await damageWasteForm.getByLabel(/Quantity/).fill('2');
  await damageWasteForm.getByLabel('Currency code').fill('ILS');
  await damageWasteForm.getByLabel('Estimated cost').fill('1.00');
  await damageWasteForm.getByLabel('Reason').fill('Synthetic unusable remainder');
  await damageWasteForm
    .getByLabel('Handling details')
    .fill('Synthetic controlled removal scenario');
  const damageWasteProposalPromise = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname.endsWith('/actions') &&
      response.request().postDataJSON()?.action === 'PROPOSE_WASTE',
  );
  await damageWasteForm
    .getByRole('button', { name: 'Propose waste handling' })
    .click();
  const damageWasteProposalResponse = await damageWasteProposalPromise;
  assert.equal(damageWasteProposalResponse.status(), 201);
  const damageWasteProposal = await damageWasteProposalResponse.json();
  const damageWasteOperation = damageWasteProposal.assessments
    .find((entry) => entry.id === damageAssessment.id)
    .wasteRecords.at(-1);
  assert.equal(damageWasteOperation.status, 'PENDING_APPROVAL');
  const stockBeforeDisposal = await db.inventoryStock.findUniqueOrThrow({
    where: { id: damageStock.id },
  });
  await approverPage.goto(
    webUrl + '/approvals/requests/' + damageWasteOperation.approvalRequest.id,
  );
  await approverPage
    .getByRole('heading', { name: 'Damage disposal', exact: true })
    .waitFor();
  const damageWasteApprovalPromise = approverPage.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname.endsWith('/decisions'),
  );
  await approverPage.getByRole('button', { name: 'Approve', exact: true }).click();
  assert.equal((await damageWasteApprovalPromise).status(), 201);
  const damageStockAfterApproval = await db.inventoryStock.findUniqueOrThrow({
    where: { id: damageStock.id },
  });
  assert.equal(damageStockAfterApproval.usableQuantity.toString(), stockBeforeDisposal.usableQuantity.toString());
  assert.equal(damageStockAfterApproval.quarantinedQuantity.toString(), stockBeforeDisposal.quarantinedQuantity.toString());

  await page.goto(webUrl + '/damage-waste/' + damageReport.id);
  await uploadDamageEvidence(
    page,
    'Waste completion evidence',
    'Synthetic disposal completion evidence',
  );
  await page
    .getByRole('button', { name: 'Confirm physical removal', exact: true })
    .click();
  const damageWasteCompletionDialog = page.getByRole('dialog');
  await damageWasteCompletionDialog.getByLabel('Actual cost (ILS)').fill('1.00');
  await damageWasteCompletionDialog
    .getByLabel('Completion details')
    .fill('Two kilograms physically removed in the synthetic QA scenario.');
  const damageWasteCompletionPromise = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname.endsWith('/actions') &&
      response.request().postDataJSON()?.action === 'COMPLETE_WASTE',
  );
  await damageWasteCompletionDialog
    .getByRole('button', { name: 'Confirm', exact: true })
    .click();
  assert.equal((await damageWasteCompletionPromise).status(), 201);
  const finalDamageStock = await db.inventoryStock.findUniqueOrThrow({
    where: { id: damageStock.id },
  });
  assert.equal(finalDamageStock.usableQuantity.toString(), '18');
  assert.equal(finalDamageStock.quarantinedQuantity.toString(), '0');
  assert.equal(finalDamageStock.damagedQuantity.toString(), '0');
  assert.equal(
    await db.stockMovement.count({
      where: { referenceId: damageWasteOperation.id, movementType: 'DISPOSAL' },
    }),
    1,
  );
  const damageFinalResponse = await authenticatedRequest(
    '/damage-waste/reports/' + damageReport.id,
  );
  assert.equal(damageFinalResponse.status(), 200);
  const damageFinalBody = await damageFinalResponse.json();
  assert.equal(damageFinalBody.status, 'RESOLVED');
  assert.equal(damageFinalBody.remaining, '0');
  assert.equal(damageFinalBody.evidence.length >= 5, true);
  const damageForeignProjectResponse = await authenticatedRequest(
    '/damage-waste?projectId=' + encodeURIComponent(foreignProject.id),
  );
  if ([403, 404].includes(damageForeignProjectResponse.status())) {
    assert(true);
  } else {
    assert.equal(damageForeignProjectResponse.status(), 200);
    const damageForeignProjectBody = await damageForeignProjectResponse.json();
    assert(Array.isArray(damageForeignProjectBody.items));
    assert(
      damageForeignProjectBody.items.every(
        (entry) => entry.projectId !== foreignProject.id,
      ),
    );
  }
  await approverPage.close();
  await damageTechnicianPage.close();

  await page.goto(webUrl + '/procurement');
  await page.getByRole('heading', { name: 'BOQ & procurement' }).waitFor();
  await page.getByLabel(/^Project/).selectOption(project.id);
  await page
    .getByRole('navigation', { name: 'Operations' })
    .getByRole('button', { name: 'Revision & demands', exact: true })
    .click();
  await page.getByLabel('Boq Id').selectOption(approvedBoq.id);
  await page
    .locator('form')
    .last()
    .getByRole('button', { name: 'Load Revision & demands', exact: true })
    .click();
  await page.getByRole('heading', { name: 'Result' }).waitFor();
  await page.getByRole('button', { name: 'New request', exact: true }).click();
  await page.getByLabel('Client Reference').fill(`${prefix}-PR`);
  await page
    .getByLabel('Demand Id')
    .selectOption(approvedBoq.bOQItems[0].demand.id);
  await page.getByLabel('Quantity').fill('4.500');
  await page
    .getByLabel('Justification')
    .fill('Synthetic browser purchase request');
  page.once('dialog', (dialog) => dialog.accept());
  await page
    .locator('form')
    .last()
    .getByRole('button', { name: 'New request', exact: true })
    .click();
  await page.getByRole('heading', { name: 'Result' }).waitFor();
  const purchaseRequest = await db.purchaseRequest.findFirstOrThrow({
    where: { projectId: project.id, clientReference: `${prefix}-PR` },
  });
  assert.equal(purchaseRequest.status, 'DRAFT');
  await page
    .getByRole('button', { name: 'Submit request', exact: true })
    .click();
  await page.getByLabel('Request Id').selectOption(purchaseRequest.id);
  page.once('dialog', (dialog) => dialog.accept());
  await page
    .locator('form')
    .last()
    .getByRole('button', { name: 'Submit request', exact: true })
    .click();
  await page.getByRole('heading', { name: 'Result' }).waitFor();
  assert.equal(
    (
      await db.purchaseRequest.findUniqueOrThrow({
        where: { id: purchaseRequest.id },
      })
    ).status,
    'PENDING_APPROVAL',
  );
  await page.screenshot({
    path: join(artifacts, 'desktop-boq-demand.png'),
    fullPage: true,
  });
  await page.getByRole('link', { name: 'Predictive analytics' }).click();
  await page.getByRole('heading', { name: 'Predictive analytics' }).waitFor();
  await page.getByLabel(/^Project/).selectOption(project.id);
  await page.getByRole('button', { name: 'Load forecast' }).click();
  await page.getByRole('heading', { name: 'Result' }).waitFor();
  await page.getByRole('link', { name: 'Assessments' }).click();
  await page.getByRole('heading', { name: 'Surplus & shortage' }).waitFor();
  await page.getByLabel(/^Project/).selectOption(project.id);
  await page.getByLabel(/^Site/).selectOption(site.id);
  await page.waitForFunction(
    (id) =>
      [...document.querySelectorAll('select[name="locationId"] option')].some(
        (option) => option.value === id,
      ),
    inventoryLocation.id,
  );
  await page.getByLabel('Location Id').selectOption(inventoryLocation.id);
  await page.getByLabel('Material Id').selectOption(material.id);
  await page.getByLabel('Safety Stock').fill('1.000');
  await page.getByLabel('Planning Horizon Days').fill('10');
  await page.getByLabel('Assessment Date').fill('2026-12-22');
  assert.deepEqual(
    await Promise.all(
      ['Safety Stock', 'Planning Horizon Days', 'Assessment Date'].map(
        async (name) => page.getByLabel(name).inputValue(),
      ),
    ),
    ['1.000', '10', '2026-12-22'],
  );
  const assessmentResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.includes('/surplus-shortage/'),
    { timeout: 15_000 },
  );
  await page
    .locator('form')
    .last()
    .getByRole('button', { name: 'Calculate assessment' })
    .click();
  const response = await assessmentResponse.catch(() => undefined);
  if (!response) {
    const submitState = await page
      .locator('form')
      .last()
      .evaluate((form) => ({
        valid: form.checkValidity(),
        controls: [...form.elements].map((element) =>
          element instanceof HTMLInputElement ||
          element instanceof HTMLSelectElement
            ? {
                name: element.name,
                value: element.value,
                disabled: element.disabled,
                type: element.type,
              }
            : { tag: element.tagName },
        ),
        html: form.outerHTML.slice(-700),
      }));
    throw new Error(
      `Assessment submit produced no response. Requests: ${observedRequests.join(', ') || '(none)'}. Form: ${JSON.stringify(submitState)}`,
    );
  }
  if (!response.ok())
    throw new Error(
      `Assessment HTTP ${response.status()}: ${(await response.text()).slice(0, 800)}`,
    );
  await page
    .getByRole('heading', { name: 'Result' })
    .waitFor({ timeout: 10_000 })
    .catch(async () => {
      const invalid = await page
        .locator('form')
        .last()
        .evaluate((form) =>
          [...form.elements]
            .filter(
              (element) =>
                element instanceof HTMLInputElement ||
                element instanceof HTMLSelectElement,
            )
            .filter((element) => !element.checkValidity())
            .map((element) => ({
              name: element.name,
              value: element.value,
              message: element.validationMessage,
            })),
        );
      throw new Error(
        `Assessment UI did not return a result; invalid=${JSON.stringify(invalid)} responses=${JSON.stringify(badResponses)}: ${(await page.locator('body').innerText()).slice(-1200)}`,
      );
    });
  assert.equal(
    await db.surplusAssessment.count({
      where: {
        companyId: company.id,
        materialId: material.id,
        locationId: inventoryLocation.id,
      },
    }),
    1,
  );
  await page.screenshot({
    path: join(artifacts, 'desktop-assessment.png'),
    fullPage: true,
  });
  const crossCompanyRequest = page.waitForResponse(
    (response) => {
      const path = new URL(response.url()).pathname;
      return (
        path.includes('/api/projects/') &&
        path.endsWith(`/projects/${foreignProject.id}`)
      );
    },
    { timeout: 10_000 },
  );
  await page.goto(`${webUrl}/projects/${foreignProject.id}`);
  const crossCompanyResponse = await crossCompanyRequest;
  assert(
    [403, 404].includes(crossCompanyResponse.status()),
    `Cross-company project access returned ${crossCompanyResponse.status()}`,
  );
  await page.goto(`${webUrl}/inventory`);
  await page.getByRole('heading', { name: 'Access denied' }).waitFor();

  await page.setViewportSize({ width: 768, height: 1024 });
  const tabletLayout = await page.evaluate(() => ({
    width: window.innerWidth,
    documentWidth: document.documentElement.scrollWidth,
  }));
  assert(
    tabletLayout.documentWidth <= tabletLayout.width + 1,
    `Tablet layout overflows horizontally (${tabletLayout.documentWidth}px > ${tabletLayout.width}px)`,
  );
  await page.screenshot({
    path: join(artifacts, 'tablet-predictive.png'),
    fullPage: true,
  });

  await page.setViewportSize({ width: 390, height: 844 });
  const mobileLayout = await page.evaluate(() => ({
    width: window.innerWidth,
    documentWidth: document.documentElement.scrollWidth,
  }));
  assert(
    mobileLayout.documentWidth <= mobileLayout.width + 1,
    `Mobile layout overflows horizontally (${mobileLayout.documentWidth}px > ${mobileLayout.width}px)`,
  );
  await page.screenshot({
    path: join(artifacts, 'mobile-predictive.png'),
    fullPage: true,
  });
  assert.deepEqual(pageErrors, [], 'Browser page errors were recorded');
  assert.deepEqual(requestFailures, [], 'Browser network requests failed');
  assert.deepEqual(
    badResponses,
    [],
    'Backend returned a server error during the browser workflow',
  );

  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('heading', { name: 'Sign in to ReBuild' }).waitFor();
  await page.getByLabel('Email').fill(approverEmail);
  await page.getByLabel('Password').fill(approverPassword);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Projects' }).waitFor();
  await page.goto(`${webUrl}/procurement`);
  await page.getByRole('heading', { name: 'BOQ & procurement' }).waitFor();
  await page.getByLabel(/^Project/).selectOption(project.id);
  await page
    .getByRole('button', { name: 'Approve request', exact: true })
    .click();
  await page.getByLabel('Request Id').selectOption(purchaseRequest.id);
  page.once('dialog', (dialog) => dialog.accept());
  await page
    .locator('form')
    .last()
    .getByRole('button', { name: 'Approve request', exact: true })
    .click();
  await page.getByRole('heading', { name: 'Result' }).waitFor();
  assert.equal(
    (
      await db.purchaseRequest.findUniqueOrThrow({
        where: { id: purchaseRequest.id },
      })
    ).status,
    'APPROVED',
  );
  const ordersEndpoint = '/projects/' + project.id + '/purchase-orders';
  assert.equal(
    (
      await authenticatedRequest(ordersEndpoint, {
        method: 'POST',
        data: {
          purchaseRequestItemId: randomUUID(),
          supplierCommitmentId: randomUUID(),
          orderNumber: prefix,
          quantity: '1.000',
        },
      })
    ).status(),
    403,
  );
  await page.screenshot({
    path: join(artifacts, 'desktop-purchase-approved.png'),
    fullPage: true,
  });
  await page.goto(`${webUrl}/approvals`);
  await page.getByRole('heading', { name: 'Approvals', exact: true }).waitFor();
  await page.goto(`${webUrl}/assessments`);
  await page.getByRole('heading', { name: 'Access denied' }).waitFor();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('heading', { name: 'Sign in to ReBuild' }).waitFor();
  // Expand the requester role only after the restricted inventory check.
  for (const code of [
    'traceability.generate',
    'traceability.scan',
    'traceability.passport',
    'transfer.drive',
    'transfer.receive',
    'inventory_stock.read',
    'reservation.create',
    'reservation.read',
  ]) {
    const [resource, action] = code.split('.');
    const permission = await db.permission.upsert({
      where: { code },
      update: {},
      create: { code, resource, action },
    });
    await db.rolePermission.create({
      data: { roleId: roleRow.id, permissionId: permission.id },
    });
  }
  const companyId = company.id,
    materialId = boqMaterial.id,
    userId = approver.id;
  const futureDate = (days) => new Date(Date.now() + days * 86400000);
  const supplier = await db.supplier.create({
    data: { companyId, name: prefix, status: 'ACTIVE' },
  });
  const now = new Date();
  const location = await db.fulfillmentLocation.create({
    data: {
      companyId,
      supplierId: supplier.id,
      latitude: 24.7,
      longitude: 46.7,
    },
  });
  const offer = await db.supplierMaterialOffer.create({
    data: {
      supplierId: supplier.id,
      materialId,
      unitPrice: '2.50',
      currencyCode: 'SAR',
      minimumOrderQuantity: 1,
    },
  });
  const quote = await db.supplierQuotation.create({
    data: {
      offerId: offer.id,
      dispatchLocationId: location.id,
      reference: prefix,
      currencyCode: 'SAR',
      unit: 'kg',
      unitPrice: '2.50',
      minimumQuantity: 1,
      deliveryIncludesTransport: false,
      validFrom: futureDate(-1),
      validUntil: futureDate(10),
      approvedAt: now,
      approvedById: userId,
    },
  });
  const commitment = await db.supplierQuantityCommitment.create({
    data: {
      quotationId: quote.id,
      reference: prefix,
      confirmedQuantity: '7',
      remainingQuantity: '7',
      confirmedAt: now,
      readyAt: futureDate(2),
      expiresAt: futureDate(10),
    },
  });
  const delivery = await db.materialBatch.create({
    data: {
      ownerCompanyId: companyId,
      supplierId: supplier.id,
      materialId,
      batchCode: prefix,
    },
  });
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'Sign out' }).waitFor();
  page.setDefaultTimeout(8000);
  await page.goto(webUrl + '/procurement');
  await page.getByLabel(/^Project/).selectOption(project.id);
  await page.getByLabel(/^Site/).selectOption(site.id);
  const form = page.locator('form').last();
  const field = (name) => form.locator('[name="' + name + '"]');
  const tab = (name) =>
    page.getByRole('button', { name, exact: true }).first().click();
  async function post(reject = false) {
    page.once('dialog', (d) => d.accept());
    const response = page.waitForResponse(
      (r) =>
        ['PATCH', 'POST'].includes(r.request().method()) &&
        r.url().includes('/purchase-orders'),
    );
    await form.locator('[type=submit]').click();
    const r = await response;
    if (reject)
      assert.equal(badResponses.pop(), '409 ' + new URL(r.url()).pathname);
    assert.equal(reject ? r.status() === 409 : r.ok(), true, await r.text());
    if (reject)
      await page
        .getByRole('alert')
        .filter({ hasText: 'outstanding demand changed' })
        .waitFor();
    else await page.getByRole('heading', { name: 'Result' }).waitFor();
  }
  await tab('Prepare order');
  const item = await db.purchaseRequestItem.findFirstOrThrow({
    where: { purchaseRequestId: purchaseRequest.id },
  });
  await field('purchaseRequestItemId').selectOption(item.id);
  await field('supplierCommitmentId').selectOption(commitment.id);
  await field('orderNumber').fill(prefix);
  await field('quantity').fill('4.500');
  await post();
  const sibling = await db.project.create({
    data: {
      companyId,
      code: prefix + '-OTHER',
      name: prefix + ' other',
      status: 'ACTIVE',
    },
  });
  assert.equal(
    (
      await authenticatedRequest(
        '/projects/' + sibling.id + '/boqs/' + draftBoq.id,
      )
    ).status(),
    404,
  );
  const isolatedOrders = await authenticatedRequest(
    '/projects/' + sibling.id + '/purchase-orders',
  );
  assert(isolatedOrders.ok());
  assert.deepEqual(await isolatedOrders.json(), []);
  assert.equal(
    (
      await authenticatedRequest(ordersEndpoint, {
        method: 'POST',
        data: {
          purchaseRequestItemId: item.id,
          supplierCommitmentId: commitment.id,
          orderNumber: prefix,
          quantity: '-1',
        },
      })
    ).status(),
    400,
  );
  const readOrder = () =>
    db.purchaseOrder.findFirstOrThrow({
      where: { projectId: project.id, orderNumber: prefix },
      include: { purchaseOrderItems: true },
    });
  const po = await readOrder();
  assert.equal(po.purchaseOrderItems[0].supplierCommitmentId, commitment.id);
  await tab('Issue order');
  await field('orderId').selectOption(po.id);
  await post();
  assert.equal((await readOrder()).status, 'ISSUED');
  await tab('Receive order');
  async function receive(usable, damaged, quarantined, reject = false) {
    await field('orderId').selectOption(po.id);
    await field('batchId').selectOption(delivery.id);
    await field('locationId').selectOption(inventoryLocation.id);
    for (const [name, value] of Object.entries({
      usable,
      damaged,
      quarantined,
    }))
      await field(name).fill(value);
    await post(reject);
  }
  async function verify(status, total, usable) {
    const persisted = await readOrder();
    assert.equal(persisted.status, status);
    assert.equal(
      persisted.purchaseOrderItems[0].receivedQuantity.toFixed(3),
      total,
    );
    const stock = await db.inventoryStock.findFirstOrThrow({
      where: { batchId: delivery.id, locationId: inventoryLocation.id },
    });
    assert.deepEqual(
      [
        stock.usableQuantity,
        stock.damagedQuantity,
        stock.quarantinedQuantity,
      ].map((q) => q.toFixed(3)),
      [usable, '0.250', '0.250'],
    );
    assert.equal(
      (
        await db.materialDemand.findUniqueOrThrow({
          where: { id: item.demandId },
        })
      ).fulfilledQuantity.toFixed(3),
      usable,
    );
    console.log(status, total, usable);
  }
  const firstReceipt = page.waitForRequest(
    (r) => r.method() === 'POST' && r.url().endsWith('/receipts'),
  );
  await receive('1.5', '0.25', '0.25');
  assert(await form.locator('[type=submit]').isDisabled());
  await verify('PARTIALLY_RECEIVED', '2.000', '1.500');
  const original = await firstReceipt;
  const outsideSite = await db.site.create({
    data: {
      projectId: sibling.id,
      name: prefix + ' other site',
      status: 'ACTIVE',
    },
  });
  const outsideLocation = await db.inventoryLocation.create({
    data: { companyId, siteId: outsideSite.id },
  });
  const outsideReceipt = await context.request.fetch(original, {
    data: {
      ...original.postDataJSON(),
      requestKey: randomUUID(),
      locationId: outsideLocation.id,
    },
  });
  assert.equal(outsideReceipt.status(), 404);
  assert.equal(
    await db.inventoryStock.count({
      where: { locationId: outsideLocation.id },
    }),
    0,
  );
  const replay = await context.request.fetch(original);
  assert(replay.ok(), await replay.text());
  await verify('PARTIALLY_RECEIVED', '2.000', '1.500');
  await tab('Start a separate receipt');
  await receive('2.501', '0', '0', true);
  await verify('PARTIALLY_RECEIVED', '2.000', '1.500');
  await receive('2.5', '0', '0');
  await verify('RECEIVED', '4.500', '4.000');
  await field('orderId')
    .locator('option')
    .filter({ hasText: /· RECEIVED$/ })
    .waitFor({ state: 'attached' });
  await page.goto(webUrl + '/traceability');
  await page.getByRole('heading', { name: 'Material traceability' }).waitFor();
  await page.goto(webUrl + '/analytics');
  await page
    .getByRole('heading', { name: 'Analytics & sustainability' })
    .waitFor();
  await page.getByLabel(/^Project/).selectOption(project.id);
  await page.goto(
    webUrl +
      '/inventory?' +
      new URLSearchParams({
        tab: 'stock',
        companyId,
        projectId: project.id,
        batchId: delivery.id,
      }),
  );
  const balanceRow = page
    .getByRole('row')
    .filter({ hasText: boqMaterial.name });
  await balanceRow.waitFor();
  await page.reload();
  await balanceRow.waitFor();
  const balances = await balanceRow.locator('td').allTextContents();
  assert.equal(Number(balances[2]), 4.5);
  assert.equal(Number(balances[3]), 4);
  console.log('Purchase completed with refreshed Inventory balances');
  const warehouse = await db.warehouse.create({
    data: {
      companyId,
      projectId: project.id,
      name: prefix,
      warehouseType: 'PROJECT',
    },
  });
  const origin = await db.inventoryLocation.create({
    data: { companyId, warehouseId: warehouse.id },
  });
  const transferMaterial = await db.material.create({
    data: {
      categoryId: category.id,
      name: prefix + ' transfer',
      code: prefix + '-TR',
      baseUnit: 'kg',
    },
  });
  const point = {
    companyId,
    verifiedAt: now,
    verifiedById: user.id,
    timeZone: 'Asia/Riyadh',
  };
  const dest = await db.fulfillmentLocation.create({
    data: { ...point, siteId: site.id, longitude: 46.7, latitude: 24.7 },
  });
  const startPoint = await db.fulfillmentLocation.create({
    data: {
      ...point,
      warehouseId: warehouse.id,
      inventoryLocationId: origin.id,
      longitude: 46.71,
      latitude: 24.71,
    },
  });
  await db.fulfillmentRate.create({
    data: {
      companyId,
      materialId: transferMaterial.id,
      originId: startPoint.id,
      destinationId: dest.id,
      vehicleProfile: 'synthetic-truck',
      currencyCode: 'SAR',
      capacityQuantity: 10,
      fixedChargePerTrip: 1,
      chargePerKilometer: 1,
      handlingPerUnit: 0,
      deliveryChargePerTrip: 0,
      handlingSeconds: 30,
      effectiveFrom: now,
      effectiveUntil: futureDate(3),
      approvedAt: now,
      approvedById: approver.id,
    },
  });
  const sourceBatch = await db.materialBatch.create({
    data: { materialId: transferMaterial.id, batchCode: prefix + '-TRANSFER' },
  });
  const sourceStock = await db.inventoryStock.create({
    data: {
      batchId: sourceBatch.id,
      locationId: origin.id,
      usableQuantity: '6',
      damagedQuantity: '0',
      quarantinedQuantity: '0',
    },
  });
  await page.goto(webUrl + '/material-matching');
  await page
    .locator('.mm-filters')
    .getByLabel(/^Company/)
    .selectOption(company.id);
  await page
    .locator('.mm-filters')
    .getByLabel(/^Project/)
    .selectOption(project.id);
  await page.locator('.mm-filters').getByLabel(/^Site/).selectOption(site.id);
  await page.getByRole('heading', { name: 'Material matching' }).waitFor();
  await tab('New request');
  await page.getByLabel('Request notes').fill(prefix);
  await page
    .getByLabel('Required by')
    .fill(futureDate(1).toISOString().slice(0, 10));
  await tab('Create draft');
  await tab('Add material item');
  await page.getByLabel('Catalog material').selectOption(transferMaterial.id);
  await page.getByLabel(/^Requested quantity/).fill('3.500');
  await tab('Save item');
  await tab('Submit request');
  await page.getByText('Request submitted.').waitFor();
  const transferRequest = await db.materialRequestItem.findFirstOrThrow({
    where: { request: { projectId: project.id, notes: prefix } },
  });
  {
    await page.goto(webUrl + '/procurement');
    await page.getByRole('heading', { name: 'BOQ & procurement' }).waitFor();
    await page.getByLabel(/^Project/).selectOption(project.id);
    await page.getByRole('button', { name: 'Create BOQ', exact: true }).click();
    await page.getByLabel('Code', { exact: true }).fill(`${prefix}-TRANSFER`);
    await page.getByLabel('Title').fill(`${prefix} browser BOQ`);
    await page.getByLabel('Item Code').fill('MAT-001');
    await page.getByLabel('Material Id').selectOption(transferMaterial.id);
    await page.getByLabel('Description').fill('Synthetic browser demand');
    await page.getByLabel('Unit', { exact: true }).fill('kg');
    await page.getByLabel('Quantity').fill('3.500');
    page.once('dialog', (dialog) => dialog.accept());
    await page
      .locator('form')
      .last()
      .getByRole('button', { name: 'Create BOQ', exact: true })
      .click();
    await page.getByRole('heading', { name: 'Result' }).waitFor();
    const draftBoq = await db.bOQ.findFirstOrThrow({
      where: { projectId: project.id, code: `${prefix}-TRANSFER` },
    });
    assert.equal(draftBoq.status, 'DRAFT');
    await page
      .getByRole('button', { name: 'Approve BOQ', exact: true })
      .click();
    await page.getByLabel('Boq Id').selectOption(draftBoq.id);
    page.once('dialog', (dialog) => dialog.accept());
    await page
      .locator('form')
      .last()
      .getByRole('button', { name: 'Approve BOQ', exact: true })
      .click();
    await page.getByRole('heading', { name: 'Result' }).waitFor();
    const approvedBoq = await db.bOQ.findFirstOrThrow({
      where: { id: draftBoq.id },
      include: { bOQItems: { include: { demand: true } } },
    });
    assert.equal(approvedBoq.status, 'APPROVED');
    assert.equal(
      approvedBoq.bOQItems[0]?.demand?.requiredQuantity.toFixed(3),
      '3.500',
    );
    await tab('Link demand');
    await field('demandId').selectOption(approvedBoq.bOQItems[0].demand.id);
    await field('requestItemId').selectOption(transferRequest.id);
    page.once('dialog', (d) => d.accept());
    await form.locator('[type=submit]').click();
    await page.getByRole('heading', { name: 'Result' }).waitFor();
  }
  await page.goto(webUrl + '/material-matching');
  await page
    .locator('.mm-filters')
    .getByLabel(/^Company/)
    .selectOption(company.id);
  await page
    .locator('.mm-filters')
    .getByLabel(/^Project/)
    .selectOption(project.id);
  await page.locator('.mm-filters').getByLabel(/^Site/).selectOption(site.id);
  const matching = page.waitForResponse(
    (r) => r.url().endsWith('/run') && r.request().method() === 'POST',
  );
  await tab('Run matching');
  const match = await matching;
  assert(match.ok(), await match.text());
  const transferItem = await db.materialRequestItem.findFirstOrThrow({
    where: { request: { projectId: project.id, notes: prefix } },
  });
  const result = await db.matchResult.findFirstOrThrow({
    where: { requestItemId: transferItem.id },
    include: { matchCandidates: true },
  });
  assert(
    result.matchCandidates.some(
      (c) => c.inventoryStockId === sourceStock.id && c.proposedQuantity.gt(0),
    ),
  );
  console.log('Transfer matching persisted');
  for (const area of ['optimization', 'what-if']) {
    if (area === 'optimization') {
      await page.goto(webUrl + '/' + area);
      await page.getByLabel(/^Project/).selectOption(project.id);
      await page.getByLabel(/^Site/).selectOption(site.id);
    } else {
      await page
        .getByRole('link', { name: 'Continue to What-if for this request' })
        .click();
    }
    await field('requestItemId').selectOption(transferItem.id);
    await field('currencyCode').fill('SAR');
    if (area === 'what-if') {
      await field('name').fill(prefix);
      await field('requiredQuantity').fill('3');
    }
    const response = page.waitForResponse(
      (r) =>
        r.request().method() === 'POST' &&
        /optimization-runs|what-if-simulations/.test(r.url()),
    );
    await form.locator('[type=submit]').click();
    const r = await response;
    assert(r.ok(), await r.text());
    await page.getByRole('heading', { name: 'Result' }).waitFor();
    if (area === 'optimization')
      assert.equal(
        (
          await db.optimizationOption.findFirstOrThrow({
            where: {
              optimizationRun: { requestItemId: transferItem.id },
              isRecommended: true,
            },
          })
        ).optionType,
        'TRANSFER',
      );
    assert.equal(
      (
        await db.inventoryStock.findUniqueOrThrow({
          where: { id: sourceStock.id },
        })
      ).usableQuantity.toFixed(3),
      '6.000',
    );
    assert.equal(
      await db.reservation.count({ where: { requestItemId: transferItem.id } }),
      0,
    );
    console.log(area, 'passed');
  }
  const run = await db.optimizationRun.findFirstOrThrow({
    where: { requestItemId: transferItem.id },
  });
  await page
    .getByRole('link', { name: 'Return to the saved recommendation' })
    .click();
  await tab('Confirm transfer');
  await field('requestItemId').selectOption(transferItem.id);
  await field('runId').selectOption(run.id);
  page.once('dialog', (d) => d.accept());
  const confirmed = page.waitForResponse((r) =>
    r.url().endsWith('/confirm-transfer'),
  );
  await form.locator('[type=submit]').click();
  const confirmation = await confirmed;
  assert(confirmation.ok(), await confirmation.text());
  const reservation = await db.reservation.findFirstOrThrow({
    where: { requestItemId: transferItem.id, status: 'ACTIVE' },
  });
  assert.equal(reservation.quantity.toFixed(3), '3.500');
  console.log('Reservation verified');
  const approveTransfer = await db.permission.upsert({
    where: { code: 'approval.transfer.approve' },
    update: {},
    create: {
      code: 'approval.transfer.approve',
      resource: 'approval',
      action: 'approve',
    },
  });
  await db.rolePermission.create({
    data: { roleId: approverRole.id, permissionId: approveTransfer.id },
  });
  await db.approvalWorkflow.create({
    data: {
      companyId,
      name: prefix,
      operationType: 'TRANSFER',
      isActive: true,
      approvalSteps: {
        create: {
          stepOrder: 1,
          name: 'Approve transfer',
          requiredPermissionId: approveTransfer.id,
        },
      },
    },
  });
  await page
    .getByRole('link', { name: 'Plan shipment for this reservation' })
    .click();
  async function action(label, suffix) {
    const pending = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/' + suffix),
    );
    const [response] = await Promise.all([pending, tab(label)]);
    assert(response.ok(), await response.text());
    console.log(label, 'OK');
    return response;
  }
  const shipment = await (await action('Create transfer', 'transfers')).json();
  const status = async (expected) =>
    assert.equal(
      (await db.transfer.findUniqueOrThrow({ where: { id: shipment.id } }))
        .status,
      expected,
    );
  await status('DRAFT');
  await page.getByLabel('Driver assignment').selectOption(user.id);
  await action('Save assignment', 'driver');
  const ready = await (await action('Prepare for dispatch', 'actions')).json();
  await status('PENDING_APPROVAL');
  async function switchUser(login, secret) {
    await tab('Sign out');
    await page.getByLabel('Email').fill(login);
    await page.getByLabel('Password').fill(secret);
    await tab('Sign in');
    await page.getByRole('button', { name: 'Sign out' }).waitFor();
    await page.getByRole('heading', { name: 'Projects' }).waitFor();
  }
  await switchUser(approverEmail, approverPassword);
  await page.goto(webUrl + '/approvals/requests/' + ready.approval.id);
  await page
    .locator('fieldset.approval-filters select')
    .filter({ has: page.locator('option[value=APPROVED]') })
    .selectOption('APPROVED');
  await action('Approve', 'decisions');
  await status('APPROVED');
  await switchUser(email, password);
  await page.goto(webUrl + '/transfer-logistics/' + transferItem.id);
  await action('Prepare for dispatch', 'actions');
  await status('READY_TO_DISPATCH');
  await page.goto(webUrl + '/driver');
  await page.getByLabel(/^Shipment/).selectOption(shipment.id);
  await action('Start trip', 'start');
  await status('IN_TRANSIT');
  assert.equal(
    (
      await db.inventoryStock.findUniqueOrThrow({
        where: { id: sourceStock.id },
      })
    ).usableQuantity.toFixed(3),
    '2.500',
  );
  await context.grantPermissions(['geolocation'], { origin: webUrl });
  await context.setGeolocation({
    latitude: 24.7,
    longitude: 46.7,
    accuracy: 5,
  });
  await action('Enable GPS sharing', 'position');
  await status('IN_TRANSIT');
  // Arrival requires two consecutive fixes. The driver UI throttles updates for 5.5 seconds.
  await delay(6000);
  const nextFix = page.waitForResponse(
    (r) => r.url().endsWith('/position') && r.request().method() === 'POST',
    { timeout: 16000 },
  );
  await context.setGeolocation({
    latitude: 24.70001,
    longitude: 46.7,
    accuracy: 5,
  });
  const fix = await nextFix;
  assert(fix.ok(), await fix.text());
  await status('ARRIVED');
  await page.goto(webUrl + '/transfer-logistics/' + transferItem.id);
  for (const damaged of ['0.5', '0']) {
    await page.getByLabel(/^Usable received/).fill('1.5');
    await page.getByLabel(/^Damaged received/).fill(damaged);
    await action('Confirm receipt', 'receipts');
    await status(damaged === '0' ? 'COMPLETED' : 'PARTIALLY_RECEIVED');
    await page
      .getByText(
        damaged === '0' ? 'Receipt complete.' : 'Partial receipt recorded.',
      )
      .first()
      .waitFor();
  }
  const split = await db.reservation.findMany({
    where: { requestItemId: transferItem.id },
  });
  assert.deepEqual(
    split.map((row) => row.status + ' ' + row.quantity.toFixed(3)).sort(),
    ['CANCELLED 0.500', 'CONSUMED 1.500', 'CONSUMED 1.500'],
  );
  assert.equal(
    await db.transferReceipt.count({ where: { transferId: shipment.id } }),
    2,
  );
  const received = await db.inventoryStock.findFirstOrThrow({
    where: { batchId: sourceBatch.id, locationId: inventoryLocation.id },
  });
  assert.deepEqual(
    [
      received.usableQuantity,
      received.damagedQuantity,
      received.quarantinedQuantity,
    ].map((q) => q.toFixed(3)),
    ['3.000', '0.500', '0.000'],
  );
  assert.equal(
    (
      await db.materialDemand.findFirstOrThrow({
        where: { projectId: project.id, materialId: transferMaterial.id },
      })
    ).fulfilledQuantity.toFixed(3),
    '3.000',
  );
  assert.equal(
    (await db.reservation.findUniqueOrThrow({ where: { id: reservation.id } }))
      .status,
    'CONSUMED',
  );
  assert(
    (await db.notification.count({
      where: { resourceId: shipment.id, eventType: 'TRANSFER_RECEIVED' },
    })) > 0,
  );
  await page.goto(webUrl + '/traceability');
  await tab('Codes & labels');
  await page
    .locator('summary')
    .filter({ hasText: 'Generate identifiers' })
    .click();
  await page
    .getByLabel('Material or batch', { exact: true })
    .fill(sourceBatch.batchCode);
  await tab('Find targets');
  await page
    .locator('fieldset.tr-choices label')
    .filter({ hasText: sourceBatch.batchCode })
    .filter({ hasText: site.name })
    .locator('input[type=radio]')
    .check();
  const code = (await (await action('Generate 1 selected', 'codes')).json())
    .items[0];
  assert.equal(code.targetId, received.id);
  await tab('Scan a label');
  await page.getByLabel('Scanned identifier').fill(code.value);
  assert.equal(
    (await (await action('Validate identifier', 'scans')).json()).result,
    'SUCCESS',
  );
  assert.deepEqual(
    await db.inventoryStock.findUniqueOrThrow({ where: { id: received.id } }),
    received,
  );
  await page.goto(webUrl + '/analytics');
  await page.getByLabel(/^Project/).selectOption(project.id);
  await tab('Load overview');
  await page.getByRole('heading', { name: 'Result' }).waitFor();
  for (const [width, height] of [
    [768, 1024],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const contentWidth = await page.evaluate(
      () => document.documentElement.scrollWidth,
    );
    assert(
      contentWidth <= width + 1,
      'Analytics overflow ' + contentWidth + ' at ' + width,
    );
    await page.screenshot({
      path: join(artifacts, 'analytics-' + width + '.png'),
      fullPage: true,
    });
  }
  assert.equal(
    (await context.request.get(webUrl + '/api' + ordersEndpoint)).status(),
    401,
  );
  await page.evaluate(() => {
    const key = 'rebuild.projectSession';
    const session = JSON.parse(sessionStorage.getItem(key));
    sessionStorage.setItem(
      key,
      JSON.stringify({ ...session, expiresAt: Date.now() - 1000 }),
    );
  });
  await page.reload();
  await page.getByRole('heading', { name: 'Sign in to ReBuild' }).waitFor();
  assert.deepEqual(consoleErrors, []);
  assert.deepEqual(badResponses, []);
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(requestFailures, []);
  await context.tracing.stop({ path: join(artifacts, 'browser-trace.zip') });
  traceStopped = true;
  console.log(
    'Browser QA passed: purchase order, partial and final classified receipts, replay and excess rejection, transfer matching, optimization, What-If, approval, driver dispatch, simulated GPS arrival, partial and final transfer receipts, notifications, QR lookup, private PDF upload/list/download integrity, invalid-file rejection, document audit and project/role isolation, damage report, independent inspection, maker/checker recovery approval, verified recovery, waste proposal and completion, stock reconciliation, invalid and valid login, project/site, analytics, predictive analytics, UI-created and approved BOQ demand, UI-created and separately approved purchase request, persisted surplus/shortage assessment, cross-company denial, separate approver role, role-based assessment denial, logout, and desktop/tablet/mobile overflow checks.',
  );
} finally {
  if (context && traceStarted && !traceStopped) {
    await context.tracing
      .stop({ path: join(artifacts, 'browser-failure-trace.zip') })
      .catch(() => {});
  }
  if (browser) await browser.close();
  for (const child of children) {
    if (child.exitCode === null) child.kill();
  }
  routing.close();
  await db.$disconnect();
}
