import 'dotenv/config';
import * as argon2 from 'argon2';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import {
  seedDemoAdministrators,
  type DemoAdminCredentials,
} from './seed-demo-accounts.js';
import { assertGraduationSeedTarget } from './graduation-seed-target.js';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required');

assertGraduationSeedTarget(databaseUrl, process.env.NODE_ENV);

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
const accountFile = resolve(process.cwd(), '.env.demo-users.json');
const accountProfiles = [
  { email: 'jana@rebuild.demo', firstName: 'Jana', lastName: 'Mohammad' },
  { email: 'sally@rebuild.demo', firstName: 'Sally', lastName: 'Amjad' },
] as const;

function loadCredentialsForMissingAccounts(missingEmails: readonly string[]) {
  if (!missingEmails.length) return {};
  if (!existsSync(accountFile))
    throw new Error('Ignored local demo credentials are required to create missing administrators');

  let configured: Record<string, DemoAdminCredentials>;
  try {
    configured = JSON.parse(readFileSync(accountFile, 'utf8')) as Record<
      string,
      DemoAdminCredentials
    >;
  } catch {
    throw new Error('Ignored local demo credential configuration is invalid');
  }
  const credentials: Record<string, DemoAdminCredentials> = {};
  for (const email of missingEmails) {
    const candidate = configured[email];
    if (
      !candidate ||
      candidate.email !== email ||
      typeof candidate.password !== 'string' ||
      candidate.password.length < 12
    )
      throw new Error(`Ignored local credentials are missing for ${email}`);
    credentials[email] = candidate;
  }
  return credentials;
}

async function main() {
  const identity = await prisma.$queryRaw<
    Array<{ database: string; role: string; is_superuser: boolean }>
  >`SELECT current_database() AS database, current_user AS role,
    (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS is_superuser`;
  const acceptance = process.env.REBUILD_GRADUATION_ACCEPTANCE === '1';
  if (
    (acceptance &&
      (identity[0]?.database !== 'rebuild_graduation_acceptance' ||
        identity[0]?.role !== 'rebuild_graduation_app')) ||
    (!acceptance &&
      (identity[0]?.database !== 'rebuild_demo' ||
        identity[0]?.role !== 'rebuild')) ||
    identity[0]?.is_superuser
  ) {
    throw new Error(
      'Demo seed refused: PostgreSQL database role identity mismatch',
    );
  }

  const existing = await prisma.user.findMany({
    where: { email: { in: accountProfiles.map(({ email }) => email) } },
    select: { email: true },
  });
  const existingEmails = new Set(existing.map(({ email }) => email));
  const missingEmails = accountProfiles
    .map(({ email }) => email)
    .filter((email) => !existingEmails.has(email));
  const credentials = loadCredentialsForMissingAccounts(missingEmails);

  await prisma.$transaction(async (tx) => {
    const permissions = await tx.permission.findMany({ where: { isActive: true }, select: { id: true } });
    if (!permissions.length) throw new Error('Run the main permission seed first');

    let company = await tx.company.findFirst({ where: { name: 'ReBuild Demo Company' } });
    if (!company) {
      company = await tx.company.create({
        data: { name: 'ReBuild Demo Company', status: 'ACTIVE' },
      });
    }

    await seedDemoAdministrators(tx, {
      companyId: company.id,
      accountProfiles,
      credentials,
      permissions,
      hashPassword: (password) => argon2.hash(password),
    });
  });
  console.log('Demo administrator seed completed. Existing account credentials and assignments were preserved.');
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : 'Demo seed failed');
    process.exitCode = 1;
  })
  .finally(async () => prisma.$disconnect());
