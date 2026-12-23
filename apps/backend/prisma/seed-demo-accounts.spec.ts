import { describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  assertDemoDatabaseTarget,
  seedDemoAdministrators,
  type DemoAdminCredentials,
  type DemoAdminProfile,
} from './seed-demo-accounts.js';

const profiles: DemoAdminProfile[] = [
  { email: 'jana@rebuild.demo', firstName: 'Jana', lastName: 'Mohammad' },
  { email: 'sally@rebuild.demo', firstName: 'Sally', lastName: 'Amjad' },
];
const credentials: Record<string, DemoAdminCredentials> = Object.fromEntries(
  profiles.map(({ email }) => [email, { email, password: `local-only-${email}` }]),
);

function memoryDatabase() {
  const users: Array<Record<string, unknown>> = [];
  const members: Array<Record<string, unknown>> = [];
  const roles: Array<Record<string, unknown>> = [];
  const assignments: Array<Record<string, unknown>> = [];
  const rolePermissions: Array<Record<string, unknown>> = [];
  let sequence = 0;
  const nextId = () => `id-${++sequence}`;
  const tx = {
    role: {
      findUnique: vi.fn(async () => roles[0] ?? null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: nextId(), ...data };
        roles.push(row);
        return row;
      }),
    },
    rolePermission: {
      createMany: vi.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => {
        for (const row of data) {
          if (!rolePermissions.some((existing) => existing.roleId === row.roleId && existing.permissionId === row.permissionId))
            rolePermissions.push(row);
        }
        return { count: data.length };
      }),
    },
    user: {
      findUnique: vi.fn(async ({ where }: { where: { email: string } }) =>
        users.find((row) => row.email === where.email) ?? null,
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: nextId(), ...data };
        users.push(row);
        return row;
      }),
    },
    companyMember: {
      findUnique: vi.fn(async ({ where }: { where: { companyId_userId: { userId: string } } }) =>
        members.find((row) => row.userId === where.companyId_userId.userId) ?? null,
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: nextId(), ...data };
        members.push(row);
        return row;
      }),
    },
    roleAssignment: {
      findFirst: vi.fn(async ({ where }: { where: { companyMemberId: string; roleId: string } }) =>
        assignments.find((row) => row.companyMemberId === where.companyMemberId && row.roleId === where.roleId) ?? null,
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: nextId(), ...data };
        assignments.push(row);
        return row;
      }),
    },
  };
  return { tx, users, members, roles, assignments, rolePermissions };
}

async function seed(
  db: ReturnType<typeof memoryDatabase>,
  configured: Readonly<Record<string, DemoAdminCredentials>> = credentials,
) {
  const hashPassword = vi.fn(async (password: string) => `argon:${password}`);
  await seedDemoAdministrators(db.tx as never, {
    companyId: 'company-demo',
    accountProfiles: profiles,
    credentials: configured,
    permissions: [{ id: 'p1' }, { id: 'p2' }],
    hashPassword,
  });
  return hashPassword;
}

describe('demo administrator seed safety', () => {
  it('creates missing administrators only from configured local credentials', async () => {
    const db = memoryDatabase();
    const hashPassword = await seed(db);
    expect(db.users.map(({ email, passwordHash }) => ({ email, passwordHash }))).toEqual(
      profiles.map(({ email }) => ({ email, passwordHash: `argon:local-only-${email}` })),
    );
    expect(db.members).toHaveLength(2);
    expect(db.assignments).toHaveLength(2);
    expect(db.assignments.every((row) => row.scopeType === 'COMPANY')).toBe(true);
    expect(hashPassword).toHaveBeenCalledTimes(2);
  });

  it('preserves existing password hashes, membership and all role scope state on rerun', async () => {
    const db = memoryDatabase();
    await seed(db);
    db.users[0]!.passwordHash = 'existing-hash-never-replaced';
    db.users[0]!.status = 'SUSPENDED';
    db.members[0]!.status = 'SUSPENDED';
    db.assignments[0]!.isActive = false;
    db.assignments[0]!.expiresAt = new Date('2026-01-01T00:00:00Z');
    const before = structuredClone({ users: db.users, members: db.members, assignments: db.assignments, rolePermissions: db.rolePermissions });
    db.tx.user.create.mockClear();
    db.tx.companyMember.create.mockClear();
    db.tx.roleAssignment.create.mockClear();
    db.tx.rolePermission.createMany.mockClear();
    const hashPassword = await seed(db, {});
    expect({ users: db.users, members: db.members, assignments: db.assignments, rolePermissions: db.rolePermissions }).toEqual(before);
    expect(hashPassword).not.toHaveBeenCalled();
    expect(db.tx.user.create).toHaveBeenCalledTimes(0);
    expect(db.tx.companyMember.create).toHaveBeenCalledTimes(0);
    expect(db.tx.roleAssignment.create).toHaveBeenCalledTimes(0);
    expect(db.tx.rolePermission.createMany).not.toHaveBeenCalled();
  });

  it('does not need the ignored credential file when both administrators already exist', async () => {
    const db = memoryDatabase();
    await seed(db);
    await expect(seed(db, {})).resolves.toBeDefined();
  });

  it('requires local credentials only for the administrator that is missing', async () => {
    const db = memoryDatabase();
    await seed(db);
    const janaUser = db.users.find((user) => user.email === profiles[0]!.email)!;
    const janaHash = janaUser.passwordHash;
    const sallyUser = db.users.find((user) => user.email === profiles[1]!.email)!;
    const sallyMember = db.members.find((member) => member.userId === sallyUser.id)!;
    const sallyAssignment = db.assignments.find((assignment) => assignment.companyMemberId === sallyMember.id)!;
    db.users.splice(db.users.indexOf(sallyUser), 1);
    db.members.splice(db.members.indexOf(sallyMember), 1);
    db.assignments.splice(db.assignments.indexOf(sallyAssignment), 1);
    const sally = { [profiles[1]!.email]: credentials[profiles[1]!.email]! };
    await seed(db, sally);
    expect(db.users).toHaveLength(2);
    expect(db.users.find((user) => user.email === profiles[0]!.email)?.passwordHash).toBe(janaHash);
  });

  it('fails before mutating role or account records when a missing account lacks local credentials', async () => {
    const db = memoryDatabase();
    await expect(seed(db, {})).rejects.toThrow('Local credentials are required');
    expect(db.roles).toHaveLength(0);
    expect(db.rolePermissions).toHaveLength(0);
    expect(db.users).toHaveLength(0);
    expect(db.members).toHaveLength(0);
    expect(db.assignments).toHaveLength(0);
  });

  it('accepts only the isolated local demo database URL', () => {
    const password = `non-operational-test-${randomUUID()}`;
    const url = (user: string, host: string, port: string, database: string) => {
      const target = new URL(`postgresql://${host}:${port}/${database}`);
      target.username = user;
      target.password = password;
      return target.toString();
    };
    expect(() => assertDemoDatabaseTarget(url('rebuild', '127.0.0.1', '55432', 'rebuild_demo'))).not.toThrow();
    for (const target of [
      url('rebuild', '127.0.0.1', '51994', 'rebuild_demo'),
      url('rebuild', '127.0.0.1', '55432', 'rebuild_qa_v2'),
      url('postgres', '127.0.0.1', '55432', 'rebuild_demo'),
      url('rebuild', 'database.internal', '55432', 'rebuild_demo'),
    ]) expect(() => assertDemoDatabaseTarget(target)).toThrow('isolated local rebuild_demo');
    expect(() => assertDemoDatabaseTarget(url('rebuild', '127.0.0.1', '55432', 'rebuild_demo'), 'production')).toThrow();
  });
});
