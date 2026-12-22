import 'dotenv/config';
import * as argon2 from 'argon2';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error('DATABASE_URL is required');
}

const url = new URL(databaseUrl);

if (
  process.env.NODE_ENV === 'production' ||
  !['localhost', '127.0.0.1'].includes(url.hostname) ||
  url.pathname !== '/rebuild_demo'
) {
  throw new Error('Demo seed requires a local rebuild_demo database');
}

const prisma = new PrismaClient({
  adapter: new PrismaPg({
    connectionString: databaseUrl,
  }),
});

const accounts = [
  {
    email: 'jana@rebuild.demo',
    password: 'RebuildDemo2026!',
    firstName: 'Jana',
    lastName: 'Mohammad',
  },
  {
    email: 'sally@rebuild.demo',
    password: 'SallyDemo2026!',
    firstName: 'Sally',
    lastName: 'Amjad',
  },
];

async function main() {
  await prisma.$transaction(async (tx) => {
    const permissions = await tx.permission.findMany({
      where: { isActive: true },
    });

    if (!permissions.length) {
      throw new Error('Run the main permission seed first');
    }

    let company = await tx.company.findFirst({
      where: { name: 'ReBuild Demo Company' },
    });

    if (!company) {
      company = await tx.company.create({
        data: {
          name: 'ReBuild Demo Company',
          status: 'ACTIVE',
        },
      });
    }

    const role = await tx.role.upsert({
      where: {
        companyId_code: {
          companyId: company.id,
          code: 'DEMO_ADMIN',
        },
      },
      update: { isActive: true },
      create: {
        companyId: company.id,
        code: 'DEMO_ADMIN',
        name: 'Demo Administrator',
        isActive: true,
      },
    });

    await tx.rolePermission.createMany({
      data: permissions.map((permission) => ({
        roleId: role.id,
        permissionId: permission.id,
      })),
      skipDuplicates: true,
    });

    for (const account of accounts) {
      const passwordHash = await argon2.hash(account.password);

      const user = await tx.user.upsert({
        where: { email: account.email },
        update: {
          passwordHash,
          status: 'ACTIVE',
        },
        create: {
          email: account.email,
          firstName: account.firstName,
          lastName: account.lastName,
          passwordHash,
          status: 'ACTIVE',
          emailVerifiedAt: new Date(),
        },
      });

      const member = await tx.companyMember.upsert({
        where: {
          companyId_userId: {
            companyId: company.id,
            userId: user.id,
          },
        },
        update: { status: 'ACTIVE' },
        create: {
          companyId: company.id,
          userId: user.id,
          status: 'ACTIVE',
          joinedAt: new Date(),
        },
      });

      const assignment = await tx.roleAssignment.findFirst({
        where: {
          companyMemberId: member.id,
          roleId: role.id,
          scopeType: 'COMPANY',
          projectId: null,
          siteId: null,
        },
      });

      if (assignment) {
        await tx.roleAssignment.update({
          where: { id: assignment.id },
          data: {
            isActive: true,
            expiresAt: null,
          },
        });
      } else {
        await tx.roleAssignment.create({
          data: {
            companyMemberId: member.id,
            roleId: role.id,
            scopeType: 'COMPANY',
            assignedById: user.id,
            assignedAt: new Date(),
            isActive: true,
          },
        });
      }

      console.log(`Account ready: ${account.email}`);
    }

    console.log(`Permissions granted: ${permissions.length}`);
  });

  console.log('Demo accounts created successfully.');
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
