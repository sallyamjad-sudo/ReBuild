import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createApprovalFixture,
  removeApprovalFixture,
  type ApprovalFixture,
} from '../../test/approval-fixture.js';
import { verifyInventoryTestUrl } from '../../test/inventory-fixture.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { verifyQaDatabaseIdentity } from '../../test/qa-database-safety.js';

const dbSuite =
  process.env.RUN_DB_INTEGRATION === '1' ? describe : describe.skip;

dbSuite('Approval PostgreSQL constraints', () => {
  let db: PrismaService;
  let fixture: ApprovalFixture;

  beforeAll(async () => {
    const url = verifyInventoryTestUrl(process.env.DATABASE_URL);
    db = new PrismaService(new ConfigService({ DATABASE_URL: url }));
    await verifyQaDatabaseIdentity(db);
    fixture = await createApprovalFixture(db, randomUUID());
  }, 45000);

  afterAll(async () => {
    if (fixture) await removeApprovalFixture(db, fixture);
    if (db) await db.$disconnect();
  }, 45000);

  it('enforces active uniqueness while allowing historical and different-operation workflows', async () => {
    const data = {
      companyId: fixture.companyA.id,
      operationType: 'STOCK_ADJUSTMENT' as const,
      name: 'Database constraint test',
    };
    await db.approvalWorkflow.create({ data: { ...data, isActive: true } });
    await expect(
      db.approvalWorkflow.create({ data: { ...data, isActive: true } }),
    ).rejects.toMatchObject({ code: 'P2002' });
    await db.approvalWorkflow.create({ data });
    await db.approvalWorkflow.create({
      data: { ...data, operationType: 'TRANSFER', isActive: true },
    });
  });

  it('deduplicates engine operations while allowing preserved legacy rows', async () => {
    const workflow = await db.approvalWorkflow.create({
      data: {
        companyId: fixture.companyA.id,
        operationType: 'STOCK_ADJUSTMENT',
        name: 'Legacy compatibility',
      },
    });
    const request = {
      workflowId: workflow.id,
      requestedById: fixture.actors.requester.user.id,
      operationType: 'STOCK_ADJUSTMENT' as const,
      operationId: randomUUID(),
      status: 'PENDING' as const,
      requestedAt: new Date(),
    };
    await db.approvalRequest.create({ data: request });
    await db.approvalRequest.create({ data: request });
    await db.approvalRequest.create({
      data: { ...request, engineManaged: true, executionStatus: 'PENDING' },
    });
    await expect(
      db.approvalRequest.create({
        data: { ...request, engineManaged: true, executionStatus: 'PENDING' },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });
});
