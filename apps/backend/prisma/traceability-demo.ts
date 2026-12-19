import { readFile, writeFile } from 'node:fs/promises';
import { createDamageFixture, damageFixtureClient } from './damage-fixture.js';
import { grantTraceabilityFixture } from './traceability-fixture.js';

type Fixture = {
  company: string;
  companyId: string;
  users: { role: string; email: string; password: string }[];
  cases?: { scenario: string; stockId: string }[];
  transport?: string;
};
const db = damageFixtureClient('rebuild_matching_qa');
try {
  let current: Fixture;
  try {
    current = JSON.parse(
      await readFile('.env.damage-demo.json', 'utf8'),
    ) as Fixture;
  } catch (error) {
    if (
      !error ||
      typeof error !== 'object' ||
      !('code' in error) ||
      error.code !== 'ENOENT'
    )
      throw error;
    const data = await createDamageFixture(db, 'rebuild_matching_qa');
    current = {
      company: data.company.name,
      companyId: data.company.id,
      users: data.users,
      cases: data.stock.map((row, index) => ({
        scenario: ['A', 'B', 'C', 'E'][index],
        stockId: row.id,
      })),
      transport: data.transport?.materialRequestItems[0].id,
    };
  }
  await grantTraceabilityFixture(
    db,
    'rebuild_matching_qa',
    current.companyId,
    current.users,
  );
  const completed = await db.damageReport.findFirst({
    where: { companyId: current.companyId, status: 'RESOLVED' },
    select: {
      id: true,
      reportCode: true,
      inventoryStock: { select: { batchId: true, id: true } },
    },
    orderBy: [{ reportedAt: 'desc' }, { id: 'desc' }],
  });
  await writeFile(
    '.env.traceability-demo.json',
    JSON.stringify({ ...current, completed }, null, 2) + '\n',
    { mode: 0o600 },
  );
  console.log(
    'Traceability roles prepared in ' +
      current.company +
      '. Credentials are in .env.traceability-demo.json.',
  );
} finally {
  await db.$disconnect();
}
