import { hash } from 'argon2';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import {
  approvalCodes,
  approvalPermissions as p,
  authorityCodes,
} from '../src/approvals/approval-permissions.js';
import {
  createInventoryFixture,
  removeInventoryFixture,
} from './inventory-fixture.js';

export async function createApprovalFixture(
  db: PrismaClient,
  password: string,
  demo = false,
) {
  const fixture = await createInventoryFixture(db, password, demo);
  const passwordHash = await hash(password);
  const [approve, supervise] = authorityCodes('STOCK_ADJUSTMENT');
  const codes = [...approvalCodes, 'projects.transition'];
  return db.$transaction(
    async (tx) => {
      await tx.permission.createMany({
        data: codes.map((code) => ({
          code,
          resource: 'approval',
          action: code.split('.').slice(1).join('.'),
        })),
        skipDuplicates: true,
      });
      const permissions = await tx.permission.findMany({
        where: {
          code: {
            in: [
              ...codes,
              'inventory.adjust',
              'inventory_stock.read',
              'inventory.inspection.read',
              'inventory.inspection.count',
              'inventory.inspection.review',
              'stock_movement.create',
            ],
          },
        },
      });
      const addPermissions = (roleId: string, codes: string[]) =>
        tx.rolePermission.createMany({
          data: permissions
            .filter((permission) => codes.includes(permission.code))
            .map((permission) => ({
              roleId,
              permissionId: permission.id,
            })),
        });
      await addPermissions(fixture.admin.role.id, [
        p.workflowManage,
        p.workflowRead,
        p.read,
        p.skip,
        p.cancel,
        'projects.transition',
      ]);
      const addUser = async (
        name: string,
        companyId: string,
        codes: string[],
        scope?: { siteId: string } | { projectId: string },
      ) => {
        const user = await tx.user.create({
          data: {
            firstName: name,
            lastName: 'Approvals',
            status: 'ACTIVE',
            passwordHash,
            email: `${name.toLowerCase()}-${fixture.label}@approval-demo.invalid`,
          },
        });
        const role = await tx.role.create({
          data: { companyId, name, code: name },
        });
        const member = await tx.companyMember.create({
          data: { companyId, userId: user.id, status: 'ACTIVE' },
        });
        await addPermissions(role.id, codes);
        const assignment = await tx.roleAssignment.create({
          data: {
            scopeType: scope
              ? 'siteId' in scope
                ? 'SITE'
                : 'PROJECT'
              : 'COMPANY',
            ...scope,
            roleId: role.id,
            companyMemberId: member.id,
            assignedById: user.id,
            assignedAt: new Date(),
          },
        });
        return { user, assignment };
      };
      const a = fixture.companyA.id;
      const tower = { projectId: fixture.tower.id };
      const stock = [
        'inventory_stock.read',
        'inventory.adjust',
        'inventory.inspection.read',
        'inventory.inspection.count',
        'inventory.inspection.review',
        'stock_movement.create',
      ];
      const requester = await addUser(
        'Requester',
        a,
        [...stock, p.decide, approve, p.cancel],
        tower,
      );
      const firstApprover = await addUser(
        'Reviewer',
        a,
        [p.decide, approve, p.read],
        tower,
      );
      const secondApprover = await addUser(
        'Supervisor',
        a,
        [p.decide, approve, supervise, p.read],
        tower,
      );
      const wrongSite = await addUser(
        'Restricted',
        a,
        [p.decide, approve, p.read, p.workflowManage],
        { projectId: fixture.civic.id },
      );
      const foreign = await addUser('External', fixture.companyB.id, [
        ...stock,
        p.decide,
        approve,
        p.read,
        p.workflowManage,
      ]);
      const actors = {
        admin: fixture.admin,
        requester,
        firstApprover,
        secondApprover,
        wrongSite,
        foreign,
      };
      const authority = (code: string) => {
        const permission = permissions.find((item) => item.code === code);
        if (!permission) throw new Error('Missing fixture permission');
        return permission.id;
      };
      const reviewPermission = authority(approve);
      const supervisorPermission = authority(supervise);
      const definition = {
        name: 'Stock adjustment controls',
        operationType: 'STOCK_ADJUSTMENT',
        steps: [
          {
            name: 'Inventory review',
            requiredPermissionId: reviewPermission,
            minimumApprovals: 2,
            isRequired: true,
          },
          {
            name: 'Supervisor review',
            requiredPermissionId: supervisorPermission,
            minimumApprovals: 1,
            isRequired: false,
          },
        ],
      };
      return {
        ...fixture,
        actors,
        definition,
        reviewPermission,
        supervisorPermission,
      };
    },
    { timeout: 30000 },
  );
}

export type ApprovalFixture = Awaited<ReturnType<typeof createApprovalFixture>>;

export async function removeApprovalFixture(
  db: PrismaClient,
  fixture: ApprovalFixture,
) {
  const companyId = { in: [fixture.companyA.id, fixture.companyB.id] };
  await db.$transaction(async (tx) => {
    await tx.stockMovement.deleteMany({
      where: { stockAdjustmentRequest: { companyId } },
    });
    await tx.stockAdjustmentRequest.deleteMany({ where: { companyId } });
    const request = { workflow: { companyId } };
    await tx.approvalDecision.deleteMany({
      where: { approvalRequest: request },
    });
    await tx.approvalStepInstance.deleteMany({
      where: { approvalRequest: request },
    });
    await tx.approvalRequest.deleteMany({ where: request });
    await tx.approvalStep.deleteMany({ where: { workflow: { companyId } } });
    await tx.approvalWorkflow.deleteMany({ where: { companyId } });
  });
  await removeInventoryFixture(db, fixture);
  await db.user.deleteMany({
    where: {
      id: {
        in: Object.entries(fixture.actors)
          .filter(([role]) => role !== 'admin')
          .map(([, actor]) => actor.user.id),
      },
    },
  });
}
