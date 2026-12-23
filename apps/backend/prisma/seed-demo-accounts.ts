import type { Prisma } from '../src/generated/prisma/client.js';

export function assertDemoDatabaseTarget(databaseUrl: string, nodeEnv?: string) {
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error('Demo seed requires a valid local database URL');
  }
  if (
    nodeEnv === 'production' ||
    url.protocol !== 'postgresql:' ||
    !['localhost', '127.0.0.1'].includes(url.hostname) ||
    url.port !== '55432' ||
    url.pathname !== '/rebuild_demo' ||
    decodeURIComponent(url.username) !== 'rebuild'
  ) {
    throw new Error('Demo seed requires the isolated local rebuild_demo database target');
  }
  return url;
}

export type DemoAdminProfile = {
  email: string;
  firstName: string;
  lastName: string;
};

export type DemoAdminCredentials = {
  email: string;
  password: string;
};

type SeedDemoAdministratorsInput = {
  companyId: string;
  accountProfiles: readonly DemoAdminProfile[];
  credentials: Readonly<Record<string, DemoAdminCredentials>>;
  permissions: readonly { id: string }[];
  hashPassword: (password: string) => Promise<string>;
};

/**
 * Seeds only missing demo administrators. Existing users, memberships, admin
 * roles, permission sets, and scope assignments are deliberately read-only.
 */
export async function seedDemoAdministrators(
  tx: Prisma.TransactionClient,
  input: SeedDemoAdministratorsInput,
) {
  const existingUsers = new Map<string, { id: string }>();
  for (const profile of input.accountProfiles) {
    const user = await tx.user.findUnique({
      where: { email: profile.email },
      select: { id: true },
    });
    if (!user) continue;
    existingUsers.set(profile.email, user);
  }
  for (const profile of input.accountProfiles) {
    if (existingUsers.has(profile.email)) continue;
    const configured = input.credentials[profile.email];
    if (!configured || configured.email !== profile.email || !configured.password)
      throw new Error(`Local credentials are required to create missing administrator ${profile.email}`);
  }

  const roleKey = {
    companyId_code: { companyId: input.companyId, code: 'DEMO_ADMIN' },
  };
  let role = await tx.role.findUnique({
    where: roleKey,
    select: { id: true, isActive: true },
  });
  let roleWasCreated = false;
  if (role && !role.isActive)
    throw new Error('Existing DEMO_ADMIN role is inactive; refusing to change it');
  if (!role) {
    role = await tx.role.create({
      data: {
        companyId: input.companyId,
        code: 'DEMO_ADMIN',
        name: 'Demo Administrator',
        isActive: true,
      },
      select: { id: true, isActive: true },
    });
    roleWasCreated = true;
  }

  if (roleWasCreated) {
    await tx.rolePermission.createMany({
      data: input.permissions.map(({ id }) => ({ roleId: role!.id, permissionId: id })),
      skipDuplicates: true,
    });
  }

  for (const profile of input.accountProfiles) {
    const user = existingUsers.get(profile.email);
    if (!user) continue;
    const member = await tx.companyMember.findUnique({
      where: {
        companyId_userId: { companyId: input.companyId, userId: user.id },
      },
      select: { id: true },
    });
    if (!member)
      throw new Error(`Existing demo administrator ${profile.email} has no company membership; refusing to change it`);
    const assignment = await tx.roleAssignment.findFirst({
      where: {
        companyMemberId: member.id,
        roleId: role.id,
        scopeType: 'COMPANY',
        projectId: null,
        siteId: null,
      },
      select: { id: true },
    });
    if (!assignment)
      throw new Error(`Existing demo administrator ${profile.email} has no DEMO_ADMIN assignment; refusing to change scopes`);
  }

  let assignedById = existingUsers.get('jana@rebuild.demo')?.id;
  for (const profile of input.accountProfiles) {
    if (existingUsers.has(profile.email)) continue;
    const configured = input.credentials[profile.email];
    if (!configured) throw new Error(`Local credentials are required to create missing administrator ${profile.email}`);

    const user = await tx.user.create({
      data: {
        email: profile.email,
        firstName: profile.firstName,
        lastName: profile.lastName,
        passwordHash: await input.hashPassword(configured.password),
        status: 'ACTIVE',
        emailVerifiedAt: new Date(),
      },
      select: { id: true },
    });
    const member = await tx.companyMember.create({
      data: {
        companyId: input.companyId,
        userId: user.id,
        status: 'ACTIVE',
        joinedAt: new Date(),
      },
      select: { id: true },
    });
    await tx.roleAssignment.create({
      data: {
        companyMemberId: member.id,
        roleId: role.id,
        scopeType: 'COMPANY',
        assignedById: assignedById ?? user.id,
        assignedAt: new Date(),
        isActive: true,
      },
    });
    assignedById ??= user.id;
  }
}
