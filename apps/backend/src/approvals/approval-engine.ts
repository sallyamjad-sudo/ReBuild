import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  AuthorizationService,
  type PermissionScope,
} from '../auth/authorization.service.js';
import type {
  ApprovalRequestStatus,
  ApprovalStepInstanceStatus,
  Prisma,
} from '../generated/prisma/client.js';
import { auditProject } from '../projects/project-audit.js';
import { databaseCode } from '../projects/project-policy.js';
import {
  approvalPermissions as p,
  type OperationType,
} from './approval-permissions.js';
import { activeWorkflow } from './workflows.service.js';

export const liveStatuses = ['PENDING', 'IN_PROGRESS'] as const;
export const requestStatuses = [
  ...liveStatuses,
  'APPROVED',
  'REJECTED',
  'CANCELLED',
] as const;

export function isPending(status: ApprovalRequestStatus) {
  return status === 'PENDING' || status === 'IN_PROGRESS';
}

export const requestInclude = {
  workflow: {
    select: {
      id: true,
      name: true,
      version: true,
      companyId: true,
      operationType: true,
    },
  },
  approvalStepInstances: {
    orderBy: { stepOrder: 'asc' },
    include: {
      approvalStep: {
        select: {
          name: true,
          isRequired: true,
          requiredPermission: { select: { code: true, isActive: true } },
        },
      },
      decisions: { orderBy: [{ decidedAt: 'asc' }, { id: 'asc' }] },
    },
  },
} satisfies Prisma.ApprovalRequestInclude;

type Request = Prisma.ApprovalRequestGetPayload<{
  include: typeof requestInclude;
}>;

// Domain integrations resolve ownership from their own persisted records in this
// transaction. Every affected scope must be returned, including destination scopes.
export interface ApprovalOperation {
  type: OperationType;
  id: string;
  requesterId: string;
  scopes: readonly PermissionScope[];
}

export interface ApprovalExecutor {
  // Read and validate only. A known domain refusal can become a blocked approval.
  prepare(
    tx: Prisma.TransactionClient,
  ): Promise<() => Promise<{ movementIds?: string[] }>>;
  // Release the domain's pending-operation guard on every terminal outcome.
  close(tx: Prisma.TransactionClient): Promise<unknown>;
}

function companyOf(scopes: readonly PermissionScope[]) {
  const companyId = scopes[0]?.companyId;
  if (!companyId || scopes.some((scope) => scope.companyId !== companyId))
    throw new ForbiddenException(
      'All affected scopes must belong to the same company',
    );
  return companyId;
}

type AuditEntry = Parameters<typeof auditProject>[1];

async function auditScopes(
  tx: Prisma.TransactionClient,
  scopes: readonly PermissionScope[],
  entry: Omit<AuditEntry, 'companyId' | 'projectId'>,
) {
  const companyId = companyOf(scopes);
  for (const projectId of new Set(scopes.map((scope) => scope.projectId)))
    await auditProject(tx, { companyId, projectId, ...entry });
}

export async function submitApproval(
  tx: Prisma.TransactionClient,
  operation: ApprovalOperation,
  summary: Record<string, unknown>,
  validate?: () => void,
) {
  const workflow = await activeWorkflow(
    tx,
    companyOf(operation.scopes),
    operation.type,
  );
  if (!workflow) return null;
  validate?.();
  const now = new Date();
  const request = await tx.approvalRequest.create({
    data: {
      workflowId: workflow.id,
      operationId: operation.id,
      operationType: operation.type,
      requestedById: operation.requesterId,
      status: 'PENDING',
      currentStepOrder: 1,
      requestedAt: now,
      engineManaged: true,
      executionStatus: 'PENDING',
      approvalStepInstances: {
        create: workflow.approvalSteps.map((step) => ({
          approvalStepId: step.id,
          stepOrder: step.stepOrder,
          requiredApprovals: step.minimumApprovals,
          permissionCode: step.requiredPermission.code,
          status: step.stepOrder === 1 ? 'ACTIVE' : 'WAITING',
          activatedAt: step.stepOrder === 1 ? now : undefined,
        })),
      },
    },
    include: { approvalStepInstances: { where: { stepOrder: 1 } } },
  });
  await auditScopes(tx, operation.scopes, {
    actorUserId: operation.requesterId,
    entityType: 'ApprovalRequest',
    entityId: request.id,
    action: 'APPROVAL_REQUEST_SUBMITTED',
    after: { ...request, ...summary },
  });
  const first = request.approvalStepInstances[0];
  await auditScopes(tx, operation.scopes, {
    actorUserId: operation.requesterId,
    entityType: 'ApprovalStepInstance',
    entityId: first.id,
    action: 'APPROVAL_STAGE_ACTIVATED',
    after: first,
  });
  return request;
}

export type ApprovalAction =
  | { type: 'APPROVED' | 'REJECTED'; stepId: string; reason?: string | null }
  | { type: 'SKIPPED'; stepId: string; reason: string }
  | { type: 'CANCELLED'; reason: string };

export async function transitionApproval(
  tx: Prisma.TransactionClient,
  auth: AuthorizationService,
  request: Request,
  operation: ApprovalOperation,
  executor: ApprovalExecutor,
  actor: string,
  action: ApprovalAction,
) {
  if (
    !request.engineManaged ||
    request.operationId !== operation.id ||
    request.workflow.companyId !== companyOf(operation.scopes) ||
    request.operationType !== operation.type ||
    request.workflow.operationType !== operation.type ||
    request.requestedById !== operation.requesterId
  )
    throw new NotFoundException('Approval request not found');
  if (!isPending(request.status))
    throw new ConflictException('This request has already been resolved');

  const current = request.approvalStepInstances.find(
    (step) =>
      step.stepOrder === request.currentStepOrder && step.status === 'ACTIVE',
  );
  if (!current || ('stepId' in action && action.stepId !== current.id))
    throw new ConflictException('This approval stage is no longer active');

  const codes =
    action.type === 'CANCELLED'
      ? [p.cancel]
      : action.type === 'SKIPPED'
        ? [p.skip]
        : [p.decide, current.permissionCode ?? ''];
  for (const scope of operation.scopes)
    await auth.assertPermissions(actor, codes, scope, tx);

  const now = new Date();
  const audit = (
    entry: Omit<AuditEntry, 'companyId' | 'projectId' | 'actorUserId'>,
  ) => auditScopes(tx, operation.scopes, { ...entry, actorUserId: actor });

  const updateStep = async (
    step: typeof current,
    status: ApprovalStepInstanceStatus,
    reason?: string | null,
  ) => {
    const after = await tx.approvalStepInstance.update({
      where: { id: step.id },
      data:
        status === 'ACTIVE'
          ? { status, activatedAt: now }
          : {
              status,
              completedAt: now,
              resolutionReason: reason,
              resolvedById: actor,
            },
    });
    await audit({
      entityType: 'ApprovalStepInstance',
      entityId: step.id,
      action: `APPROVAL_STAGE_${status === 'ACTIVE' ? 'ACTIVATED' : status}`,
      before: step,
      after,
    });
  };

  let status: ApprovalRequestStatus = 'IN_PROGRESS';
  let currentStepOrder: number | null = current.stepOrder;
  let executionStatus = request.executionStatus;
  let failureReason: string | undefined;
  let executedAt: Date | undefined;
  let resolutionReason: string | null | undefined;
  let movementIds: string[] | undefined;

  if (
    action.type === 'CANCELLED' ||
    action.type === 'REJECTED' ||
    action.type === 'SKIPPED'
  ) {
    if (!action.reason?.trim())
      throw new BadRequestException('A reason is required');
  }

  if (action.type === 'APPROVED' || action.type === 'REJECTED') {
    if (actor === request.requestedById)
      throw new ForbiddenException(
        'Requesters cannot decide their own requests',
      );
    if (
      !current.permissionCode ||
      !current.approvalStep.requiredPermission.isActive ||
      current.approvalStep.requiredPermission.code !== current.permissionCode
    )
      throw new ForbiddenException(
        'The required approval permission is unavailable',
      );
    if (current.decisions.some((decision) => decision.decidedById === actor))
      throw new ConflictException('You already decided this approval stage');
    const decision = await tx.approvalDecision
      .create({
        data: {
          approvalRequestId: request.id,
          approvalStepInstanceId: current.id,
          approvalStepId: current.approvalStepId,
          decidedById: actor,
          decision: action.type,
          comment: action.reason,
          decidedAt: now,
        },
      })
      .catch((error: unknown) => {
        if (databaseCode(error, 'P2002'))
          throw new ConflictException(
            'You already decided this approval stage',
          );
        throw error;
      });
    await audit({
      entityType: 'ApprovalDecision',
      entityId: decision.id,
      action: `APPROVAL_DECISION_${action.type}`,
      after: decision,
    });
  }

  if (action.type === 'CANCELLED' || action.type === 'REJECTED') {
    status = action.type;
    currentStepOrder = null;
    executionStatus = 'ABANDONED';
    resolutionReason = action.reason;
    await updateStep(current, action.type, action.reason);
    for (const step of request.approvalStepInstances.filter(
      (stage) => stage.status === 'WAITING',
    ))
      await updateStep(step, 'CANCELLED');
    await executor.close(tx);
  } else {
    const approved = new Set(
      current.decisions
        .filter((decision) => decision.decision === 'APPROVED')
        .map((decision) => decision.decidedById),
    );
    if (action.type === 'APPROVED') approved.add(actor);
    if (action.type === 'SKIPPED' && current.approvalStep.isRequired)
      throw new ConflictException(
        'A required approval stage cannot be skipped',
      );
    if (
      action.type === 'SKIPPED' ||
      approved.size >= current.requiredApprovals
    ) {
      await updateStep(
        current,
        action.type === 'SKIPPED' ? 'SKIPPED' : 'APPROVED',
        action.type === 'SKIPPED' ? action.reason : undefined,
      );
      const next = request.approvalStepInstances.find(
        (step) =>
          step.stepOrder === current.stepOrder + 1 && step.status === 'WAITING',
      );
      if (next) {
        await updateStep(next, 'ACTIVE');
        currentStepOrder = next.stepOrder;
      } else {
        status = 'APPROVED';
        currentStepOrder = null;
        let execute:
          Awaited<ReturnType<ApprovalExecutor['prepare']>> | undefined;
        try {
          execute = await executor.prepare(tx);
        } catch (error) {
          if (error instanceof ForbiddenException)
            failureReason =
              'The requester no longer has authorization. Submit a new request.';
          else if (
            error instanceof ConflictException ||
            error instanceof BadRequestException ||
            error instanceof NotFoundException
          )
            failureReason = error.message;
          else throw error;
        }
        if (execute) {
          ({ movementIds } = await execute());
          executedAt = new Date();
          executionStatus = 'EXECUTED';
        } else {
          executionStatus = 'BLOCKED';
        }
        await executor.close(tx);
      }
    }
  }

  const after = await tx.approvalRequest.update({
    where: { id: request.id },
    data: {
      status,
      currentStepOrder,
      executionStatus,
      executedAt,
      failureReason,
      resolutionReason,
      completedAt: currentStepOrder === null ? now : undefined,
      resolvedById: currentStepOrder === null ? actor : undefined,
    },
  });
  if (status !== request.status)
    await audit({
      entityType: 'ApprovalRequest',
      entityId: request.id,
      action: `APPROVAL_REQUEST_${status}`,
      before: request,
      after,
    });
  if (status === 'APPROVED')
    await audit({
      entityType: 'ApprovalRequest',
      entityId: request.id,
      action: `APPROVAL_EXECUTION_${executionStatus}`,
      before: request,
      after: { ...after, movementIds },
    });
  return after;
}
