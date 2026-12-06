import { writeFile } from 'node:fs/promises';
import { createDamageFixture, damageFixtureClient } from './damage-fixture.js';

const db = damageFixtureClient('rebuild_matching_qa');
try {
  const data = await createDamageFixture(db, 'rebuild_matching_qa');
  const output = {
    company: data.company.name,
    companyId: data.company.id,
    generatedAt: new Date(),
    users: data.users.map(({ role, email, password }) => ({
      role,
      email,
      password,
    })),
    cases: data.stock.map((stock, index) => ({
      scenario: ['A', 'B', 'C', 'E'][index],
      stockId: stock.id,
    })),
    request: { id: data.request.id, itemId: data.item.id },
    transport: data.transport?.materialRequestItems[0].id,
  };
  await writeFile(
    '.env.damage-demo.json',
    JSON.stringify(output, null, 2) + '\n',
    { mode: 0o600 },
  );
  console.log(
    `Prepared ${data.company.name}. Local accounts are in .env.damage-demo.json.`,
  );
} finally {
  await db.$disconnect();
}
