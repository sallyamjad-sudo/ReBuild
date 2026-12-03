import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import {
  createInventoryFixture,
  verifyInventoryTestUrl,
} from '../test/inventory-fixture.js';

const connectionString = verifyInventoryTestUrl(process.env.DATABASE_URL);
const password = process.env.INVENTORY_DEMO_PASSWORD;
if (!password || password.length < 12)
  throw new Error(
    'Set INVENTORY_DEMO_PASSWORD to a test-only password of at least 12 characters',
  );
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
try {
  const fixture = await createInventoryFixture(db, password, true);
  console.log(`Created isolated fixture ${fixture.label} in rebuild_test_db.`);
  console.log(`Manager account ${fixture.admin.user.email}`);
  console.log(`Site reader account ${fixture.reader.user.email}`);
  console.log(`Site counter account ${fixture.counter.user.email}`);
} finally {
  await db.$disconnect();
}
