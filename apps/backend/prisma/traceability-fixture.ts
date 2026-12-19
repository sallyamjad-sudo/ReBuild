import type { PrismaClient } from '../src/generated/prisma/client.js';
import { tracePermissions as p } from '../src/traceability/traceability-policy.js';

const capabilities: Record<string, string[]> = {
  operator: Object.values(p),
  technician: [p.read, p.scan, p.passport, p.history],
  approver: [p.read, p.passport],
  observer: [p.read, p.scan, p.passport, p.history],
  'other-site': [p.read, p.scan, p.passport, p.history, p.print],
  'outside-company': [
    p.read,
    p.scan,
    p.passport,
    p.history,
    p.print,
    p.manage,
    p.generate,
  ],
};

export async function grantTraceabilityFixture(
  db: PrismaClient,
  database: 'rebuild_matching_qa' | 'rebuild_test_db',
  companyId: string,
  accounts: { role: string; email: string }[],
) {
  const [connection] = await db.$queryRaw<
    { name: string }[]
  >`SELECT current_database() AS name`;
  if (connection?.name !== database)
    throw new Error('Traceability fixture requires an isolated database');
  const company = await db.company.findUniqueOrThrow({
    where: { id: companyId },
  });
  if (!company.name.startsWith('Damage QA '))
    throw new Error('Choose an isolated Damage QA company');
  await db.$transaction(async (tx) => {
    const definitions = new Map<string, string>();
    for (const code of Object.values(p)) {
      const entry = await tx.permission.upsert({
        where: { code },
        update: {},
        create: {
          code,
          resource: 'traceability',
          action: code.slice('traceability.'.length),
        },
      });
      definitions.set(code, entry.id);
    }
    for (const account of accounts) {
      const suffix = account.email.split('@')[0].split('-').at(-1);
      if (
        !suffix ||
        account.email !== `damage-${account.role}-${suffix}@example.invalid` ||
        company.name !== 'Damage QA ' + suffix
      )
        throw new Error('Account does not belong to the selected QA fixture');
      const where = {
        companyMember: {
          user: { email: account.email },
          ...(account.role === 'outside-company'
            ? { company: { name: 'Damage QA external ' + suffix } }
            : { companyId }),
        },
      };
      const assignment = await tx.roleAssignment.findFirstOrThrow({ where });
      await tx.rolePermission.createMany({
        skipDuplicates: true,
        data: (capabilities[account.role] ?? []).map((code) => ({
          roleId: assignment.roleId,
          permissionId: definitions.get(code)!,
        })),
      });
    }
  });
}
