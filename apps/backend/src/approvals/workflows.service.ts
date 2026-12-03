import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AuthorizationService } from '../auth/authorization.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { auditProject } from '../projects/project-audit.js';
import {
  choice,
  fields,
  pagination,
  requiredText,
  uuid,
} from '../projects/project-input.js';
import { databaseCode, serializable } from '../projects/project-policy.js';
import {
  approvalPermissions as p,
  authorityCodes,
  operationTypes,
} from './approval-permissions.js';

const workflowSteps = {
  orderBy: { stepOrder: 'asc' },
  include: {
    requiredPermission: { select: { id: true, code: true, isActive: true } },
  },
} satisfies Prisma.ApprovalWorkflow$approvalStepsArgs;

export function workflowInput(input: unknown) {
  const body = fields(input, ['name', 'operationType', 'steps']);
  const name = requiredText(body.name, 'name', 200);
  const operationType = choice(
    body.operationType,
    'operation type',
    operationTypes,
  );
  if (!Array.isArray(body.steps) || body.steps.length > 50)
    throw new BadRequestException('Provide an ordered list of up to 50 steps');
  const steps = (body.steps as unknown[]).map((value, index) => {
    const step = fields(value, [
      'name',
      'requiredPermissionId',
      'minimumApprovals',
      'isRequired',
    ]);
    const { minimumApprovals, isRequired } = step;
    if (
      typeof minimumApprovals !== 'number' ||
      !Number.isInteger(minimumApprovals) ||
      minimumApprovals < 1 ||
      minimumApprovals > 2147483647
    )
      throw new BadRequestException(
        'Minimum approvals must be a positive integer',
      );
    if (typeof isRequired !== 'boolean')
      throw new BadRequestException('A step must be required or optional');
    return {
      name: requiredText(step.name, 'step name', 150),
      stepOrder: index + 1,
      requiredPermissionId: uuid(
        step.requiredPermissionId,
        'approval permission',
      ),
      minimumApprovals,
      isRequired,
    };
  });
  return { name, operationType, steps };
}

export async function activeWorkflow(
  tx: Prisma.TransactionClient,
  companyId: string,
  operationType: (typeof operationTypes)[number],
) {
  const workflow = await tx.approvalWorkflow.findFirst({
    where: {
      companyId,
      operationType,
      isActive: true,
      company: { status: 'ACTIVE' },
    },
    include: { approvalSteps: workflowSteps },
  });
  if (workflow) assertActivatable(workflow);
  return workflow;
}

function assertActivatable(
  workflow: Prisma.ApprovalWorkflowGetPayload<{
    include: { approvalSteps: typeof workflowSteps };
  }>,
) {
  const allowed = authorityCodes(workflow.operationType);
  if (!workflow.approvalSteps.some((step) => step.isRequired))
    throw new ConflictException(
      'A workflow must have at least one required step',
    );
  if (
    workflow.approvalSteps.some(
      (step, index) =>
        step.stepOrder !== index + 1 ||
        step.minimumApprovals < 1 ||
        !step.requiredPermission.isActive ||
        !allowed.includes(step.requiredPermission.code),
    )
  )
    throw new ConflictException(
      'Workflow steps must use valid, active approval permissions and contiguous ordering',
    );
}

@Injectable()
export class WorkflowsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthorizationService,
  ) {}

  async list(actor: string, query: Record<string, unknown>) {
    const { page, pageSize, skip } = pagination(query);
    const companyId =
      query.companyId === undefined
        ? undefined
        : uuid(query.companyId, 'company');
    const operationType =
      query.operationType === undefined
        ? undefined
        : choice(query.operationType, 'operation type', operationTypes);
    return this.prisma.$transaction(
      async (tx) => {
        const grants = await this.auth.grants(
          actor,
          [p.workflowRead, p.workflowManage],
          tx,
          companyId,
        );
        const where = {
          companyId: {
            in: grants
              .filter((grant) => !grant.projectId && !grant.siteId)
              .map((grant) => grant.companyId),
          },
          operationType,
        };
        const [items, total] = await Promise.all([
          tx.approvalWorkflow.findMany({
            where,
            skip,
            take: pageSize,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          }),
          tx.approvalWorkflow.count({ where }),
        ]);
        return { page, pageSize, total, items };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async detail(actor: string, id: string) {
    return this.prisma.$transaction(
      async (tx) => {
        const workflow = await this.load(tx, id);
        const grants = await this.auth.grants(
          actor,
          [p.workflowRead, p.workflowManage],
          tx,
          workflow.companyId,
        );
        if (!grants.some((grant) => !grant.projectId && !grant.siteId))
          throw new NotFoundException('Workflow not found');
        const versions = await tx.approvalWorkflow.findMany({
          where: {
            companyId: workflow.companyId,
            OR: [
              { id: workflow.versionGroupId ?? id },
              { versionGroupId: workflow.versionGroupId ?? id },
            ],
          },
          orderBy: { version: 'desc' },
          select: { id: true, version: true, isActive: true, name: true },
        });
        const warnings = await this.warnings(tx, workflow);
        return { ...workflow, versions, warnings };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async save(actor: string, input: unknown, previousId?: string) {
    const body = fields(
      input,
      previousId
        ? ['name', 'operationType', 'steps']
        : ['companyId', 'name', 'operationType', 'steps'],
    );
    const { companyId: suppliedCompany, ...definition } = body;
    const { steps, ...data } = workflowInput(definition);
    try {
      return await serializable(this.prisma, async (tx) => {
        const previous = previousId
          ? await this.load(tx, previousId)
          : undefined;
        const companyId =
          previous?.companyId ?? uuid(suppliedCompany, 'company');
        await this.assertManage(tx, actor, companyId, !!previous);
        if (previous && previous.operationType !== data.operationType)
          throw new BadRequestException(
            'A new operation type requires a separate workflow',
          );
        const versionGroupId =
          previous?.versionGroupId ?? previous?.id ?? randomUUID();
        if (
          previous &&
          (await tx.approvalWorkflow.findFirst({
            where: { versionGroupId, version: { gt: previous.version } },
            select: { id: true },
          }))
        )
          throw new ConflictException('Edit the latest workflow version');
        const permissions = await tx.permission.findMany({
          where: {
            id: { in: steps.map((step) => step.requiredPermissionId) },
            code: { in: authorityCodes(data.operationType) },
            isActive: true,
          },
          select: { id: true },
        });
        if (
          steps.some(
            (step) =>
              !permissions.some(({ id }) => id === step.requiredPermissionId),
          )
        )
          throw new BadRequestException(
            'Choose an active approval permission for this operation type',
          );
        const workflow = await tx.approvalWorkflow.create({
          data: {
            ...data,
            companyId,
            versionGroupId,
            version: (previous?.version ?? 0) + 1,
            approvalSteps: { create: steps },
          },
        });
        await auditProject(tx, {
          companyId,
          actorUserId: actor,
          entityType: 'ApprovalWorkflow',
          entityId: workflow.id,
          action: previous
            ? 'APPROVAL_WORKFLOW_VERSION_CREATED'
            : 'APPROVAL_WORKFLOW_CREATED',
          before: previous && { ...previous, steps: previous.approvalSteps },
          after: { ...workflow, steps, previousVersionId: previous?.id },
        });
        return workflow;
      });
    } catch (error) {
      if (databaseCode(error, 'P2002'))
        throw new ConflictException('A newer workflow version already exists');
      throw error;
    }
  }

  async setActive(actor: string, id: string, isActive: boolean) {
    try {
      return await serializable(this.prisma, async (tx) => {
        const workflow = await this.load(tx, id);
        await this.assertManage(tx, actor, workflow.companyId, true);
        if (workflow.isActive === isActive) return workflow;
        if (isActive) {
          assertActivatable(workflow);
          if (
            await tx.approvalWorkflow.findFirst({
              where: {
                companyId: workflow.companyId,
                operationType: workflow.operationType,
                isActive: true,
              },
              select: { id: true },
            })
          )
            throw new ConflictException(
              'Deactivate the current workflow before activating another version',
            );
        }
        const result = await tx.approvalWorkflow.update({
          where: { id },
          data: { isActive },
        });
        await auditProject(tx, {
          companyId: workflow.companyId,
          actorUserId: actor,
          entityType: 'ApprovalWorkflow',
          entityId: id,
          action: isActive
            ? 'APPROVAL_WORKFLOW_ACTIVATED'
            : 'APPROVAL_WORKFLOW_DEACTIVATED',
          before: workflow,
          after: result,
        });
        return result;
      });
    } catch (error) {
      if (databaseCode(error, 'P2002'))
        throw new ConflictException(
          'Another workflow is already active for this operation',
        );
      throw error;
    }
  }

  private async load(tx: Prisma.TransactionClient, id: string) {
    const workflow = await tx.approvalWorkflow.findUnique({
      where: { id },
      include: { approvalSteps: workflowSteps },
    });
    if (!workflow) throw new NotFoundException('Workflow not found');
    return workflow;
  }

  private async assertManage(
    tx: Prisma.TransactionClient,
    actor: string,
    companyId: string,
    existing: boolean,
  ) {
    try {
      await this.auth.assertPermission(
        actor,
        p.workflowManage,
        { companyId },
        tx,
      );
    } catch (error) {
      if (existing && error instanceof ForbiddenException)
        throw new NotFoundException('Workflow not found');
      throw error;
    }
  }

  private async warnings(
    tx: Prisma.TransactionClient,
    workflow: Awaited<ReturnType<WorkflowsService['load']>>,
  ) {
    if (!workflow.approvalSteps.length) return [];
    const codes = workflow.approvalSteps.map(
      (step) => step.requiredPermission.code,
    );
    const members = await tx.companyMember.findMany({
      where: {
        companyId: workflow.companyId,
        status: 'ACTIVE',
        user: { status: 'ACTIVE' },
        roleAssignments: {
          some: {
            isActive: true,
            role: {
              isActive: true,
              rolePermissions: {
                some: { permission: { code: { in: codes }, isActive: true } },
              },
            },
          },
        },
      },
      select: { userId: true },
    });
    const grants = await Promise.all(
      members.map(({ userId }) =>
        this.auth.grants(userId, [p.decide, ...codes], tx, workflow.companyId),
      ),
    );
    return workflow.approvalSteps.map((step) => {
      const code = step.requiredPermission.code;
      const candidates = grants.filter((rows) =>
        rows.some(
          (authority) =>
            authority.code === code &&
            rows.some(
              (decide) =>
                decide.code === p.decide &&
                (this.auth.applies(decide, authority) ||
                  this.auth.applies(authority, decide)),
            ),
        ),
      ).length;
      return {
        stepOrder: step.stepOrder,
        candidates,
        minimumApprovals: step.minimumApprovals,
        message:
          candidates < step.minimumApprovals
            ? 'Too few potential approvers across this company.'
            : 'Confirm enough approvers in each relevant project or site after excluding the requester.',
      };
    });
  }
}
