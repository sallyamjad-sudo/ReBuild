import 'dotenv/config';
import { ConfigService } from '@nestjs/config';
import { AuthorizationService } from '../src/auth/authorization.service.js';
import { WorkflowsService } from '../src/approvals/workflows.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createApprovalFixture } from '../test/approval-fixture.js';
import { verifyInventoryTestUrl } from '../test/inventory-fixture.js';

const url = verifyInventoryTestUrl(process.env.DATABASE_URL);
const password = process.env.APPROVAL_DEMO_PASSWORD;
if (!password || password.length < 12)
  throw new Error(
    'Set APPROVAL_DEMO_PASSWORD to a test-only password of at least 12 characters',
  );
const db = new PrismaService(new ConfigService({ DATABASE_URL: url }));
try {
  const fixture = await createApprovalFixture(db, password, true);
  const workflows = new WorkflowsService(db, new AuthorizationService(db));
  const workflow = await workflows.save(fixture.actors.admin.user.id, {
    companyId: fixture.companyA.id,
    ...fixture.definition,
  });
  await workflows.setActive(fixture.actors.admin.user.id, workflow.id, true);
  console.log(
    `Created isolated approval fixture ${fixture.label} in rebuild_test_db.`,
  );
  for (const [role, { user }] of Object.entries(fixture.actors))
    console.log(`${role} ${user.email}`);
  console.log(
    `Workflow company ${fixture.companyA.name} (${fixture.companyA.id})`,
  );
  console.log(
    `Company without workflow ${fixture.companyB.name} (${fixture.companyB.id})`,
  );
  console.log(`Direct adjustment stock ${fixture.protectedStock.id}`);
  console.log(`Reconciliation warehouse stock ${fixture.warehouseStock.id}`);
  console.log(`Immediate adjustment stock ${fixture.foreignStock.id}`);
} finally {
  await db.$disconnect();
}
