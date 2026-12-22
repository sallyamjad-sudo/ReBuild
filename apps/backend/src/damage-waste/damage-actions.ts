import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { PermissionScope } from '../auth/authorization.service.js';
import type {
  DamageReport,
  DamageStockCondition,
  Prisma,
} from '../generated/prisma/client.js';
import { quantity, sum, zero } from '../inventory/inventory-quantities.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import {
  choice,
  optionalText,
  requiredText,
  uuid,
} from '../projects/project-input.js';
import { assertLocationAcceptsActivity } from '../projects/project-policy.js';
import {
  requestWasteApproval,
  wasteApprovalInclude,
} from './damage-approval.js';
import { assessmentInclude } from './damage-read.service.js';
import {
  allowedOperations,
  assessmentCapacity,
  assessmentConditions,
  comparisonEligibilityIsCurrent,
  currency,
  damagePermissions as p,
  evaluateOptions,
  money,
  type Outcome,
  recoveryTypes,
  requireCapacity,
  technicalExclusion,
  wasteTypes,
} from './damage-rules.js';
import {
  affectedField,
  damageEvent,
  damageMovement,
  notifyDamage,
  stockCondition,
  type DamageStock,
} from './damage-stock.js';

export const actionFields = {
  START_INSPECTION: [],
  CANCEL_REPORT: ['reason'],
  ASSESS: [
    'condition',
    'quantity',
    'findings',
    'recommendations',
    'operations',
    'reuseCleared',
    'restrictions',
    'alternativeApplication',
  ],
  COMPARE: ['assessmentId', 'quantity', 'currency', 'estimates'],
  PROPOSE_RECOVERY: [
    'assessmentId',
    'quantity',
    'type',
    'estimatedCost',
    'currency',
    'notes',
    'decisionRunId',
    'selectionReason',
  ],
  PROPOSE_WASTE: [
    'assessmentId',
    'quantity',
    'type',
    'estimatedCost',
    'estimatedProceeds',
    'currency',
    'reason',
    'handlingDetails',
    'decisionRunId',
    'selectionReason',
  ],
  APPROVE_RECOVERY: ['operationId'],
  REJECT_RECOVERY: ['operationId', 'reason'],
  START_RECOVERY: ['operationId'],
  VERIFY_RECOVERY: ['operationId', 'quantity', 'verificationNotes'],
  COMPLETE_RECOVERY: ['operationId', 'actualCost', 'notes'],
  CANCEL_RECOVERY: ['operationId', 'reason'],
  COMPLETE_WASTE: [
    'operationId',
    'actualCost',
    'actualProceeds',
    'handlingDetails',
  ],
  CANCEL_WASTE: ['operationId', 'reason'],
} as const;
export type DamageAction = keyof typeof actionFields;
export const authority: Record<DamageAction, string> = {
  START_INSPECTION: p.assess,
  CANCEL_REPORT: p.report,
  ASSESS: p.assess,
  COMPARE: p.propose,
  PROPOSE_RECOVERY: p.propose,
  PROPOSE_WASTE: p.propose,
  APPROVE_RECOVERY: p.approveRecovery,
  REJECT_RECOVERY: p.approveRecovery,
  START_RECOVERY: p.completeRecovery,
  VERIFY_RECOVERY: p.verifyRecovery,
  COMPLETE_RECOVERY: p.completeRecovery,
  CANCEL_RECOVERY: p.completeRecovery,
  COMPLETE_WASTE: p.completeWaste,
  CANCEL_WASTE: p.completeWaste,
};

type Context = {
  report: DamageReport;
  stock: DamageStock;
  scope: PermissionScope;
};
type Source = { condition: DamageStockCondition; held: Prisma.Decimal };
type ActionInput = Record<string, unknown>;
type RecordEvent = (
  type: string,
  detail?: Parameters<typeof damageEvent>[4],
) => ReturnType<typeof damageEvent>;

export async function applyDamageAction(
  tx: Prisma.TransactionClient,
  notifications: NotificationsService,
  actor: string,
  context: Context,
  source: Source,
  action: DamageAction,
  body: ActionInput,
) {
  const { report, stock, scope } = context;
  const id = report.id;
  const record: RecordEvent = (type, detail) =>
    damageEvent(tx, id, actor, type, detail);
  if (action === 'START_INSPECTION') {
    if (report.status !== 'REPORTED')
      throw new ConflictException('Inspection has already started');
    await tx.damageReport.update({
      where: { id },
      data: { status: 'UNDER_INSPECTION' },
    });
    return record('INSPECTION_STARTED');
  }
  if (action === 'CANCEL_REPORT') {
    const reason = requiredText(body.reason, 'reason', 4000);
    if (report.status !== 'REPORTED' || report.receiptId)
      throw new ConflictException(
        'Only uninspected manual reports can be cancelled',
      );
    await tx.damageReport.update({
      where: { id },
      data: { status: 'CANCELLED', heldQuantity: zero },
    });
    return record('CANCELLED', {
      details: { reason, condition: source.condition },
    });
  }
  if (action === 'ASSESS') {
    if (report.status !== 'UNDER_INSPECTION')
      throw new ConflictException(
        'Start inspection before assessing the report',
      );
    const condition = choice(body.condition, 'condition', assessmentConditions);
    const amount = quantity(body.quantity);
    const prior = await tx.damageAssessment.aggregate({
      where: { damageReportId: id },
      _sum: { assessedQuantity: true },
    });
    const remaining = report.reportedQuantity.minus(
      prior._sum.assessedQuantity ?? zero,
    );
    requireCapacity(amount, remaining);
    if (
      body.reuseCleared !== undefined &&
      typeof body.reuseCleared !== 'boolean'
    )
      throw new BadRequestException('reuseCleared must be a boolean');
    const assessment = await tx.damageAssessment.create({
      data: {
        damageReportId: id,
        assessedById: actor,
        assessedAt: new Date(),
        assessedQuantity: amount,
        condition,
        findings: requiredText(body.findings, 'findings', 4000),
        recommendations: optionalText(
          body.recommendations,
          'recommendations',
          4000,
        ),
        permittedOperations: allowedOperations(condition, body.operations),
        reuseCleared: body.reuseCleared === true,
        restrictions: optionalText(body.restrictions, 'restrictions', 4000),
        alternativeApplication: optionalText(
          body.alternativeApplication,
          'alternative application',
          4000,
        ),
      },
    });
    if (amount.eq(remaining)) {
      await tx.damageReport.update({
        where: { id },
        data: { status: 'ASSESSED' },
      });
      await notifyDamage(
        notifications,
        tx,
        scope,
        id,
        'DAMAGE_ASSESSED',
        assessment.id,
        [p.propose],
      );
    }
    return record('ASSESSED_PORTION', {
      quantity: amount,
      operationId: assessment.id,
      details: { condition },
    });
  }

  if (
    action === 'COMPARE' ||
    action === 'PROPOSE_RECOVERY' ||
    action === 'PROPOSE_WASTE'
  ) {
    assertLocationAcceptsActivity(stock.location);
    const assessment = await tx.damageAssessment.findFirst({
      where: {
        id: uuid(body.assessmentId, 'assessmentId'),
        damageReportId: id,
      },
      include: assessmentInclude,
    });
    if (!assessment) throw new NotFoundException('Assessment not found');
    const amount = quantity(body.quantity);
    requireCapacity(amount, assessmentCapacity(assessment));
    const currencyCode = currency(body.currency);
    const exclusionFor = (option: Outcome) =>
      technicalExclusion(option, assessment, stock.batch);
    if (action === 'COMPARE') {
      const result = evaluateOptions(amount, body.estimates, exclusionFor);
      const run = await tx.damageDecisionRun.create({
        data: {
          assessmentId: assessment.id,
          actorId: actor,
          quantity: amount,
          currency: currencyCode,
          inputs: body.estimates as Prisma.InputJsonValue,
          result,
        },
      });
      return record('OPTIONS_COMPARED', {
        operationId: run.id,
        quantity: amount,
      });
    }
    const type = choice(
      body.type,
      'outcome',
      action === 'PROPOSE_RECOVERY' ? recoveryTypes : wasteTypes,
    );
    const exclusion = exclusionFor(type);
    if (exclusion) throw new ConflictException(exclusion);
    const estimatedCost = money(body.estimatedCost, 'Estimated cost');
    const decisionRunId = body.decisionRunId
      ? uuid(body.decisionRunId, 'decisionRunId')
      : undefined;
    let selectionReason = optionalText(
      body.selectionReason,
      'selection reason',
      4000,
    );
    if (decisionRunId) {
      const run = await tx.damageDecisionRun.findFirst({
        where: { id: decisionRunId, assessmentId: assessment.id },
      });
      if (!run || run.currency !== currencyCode || !run.quantity.eq(amount))
        throw new BadRequestException(
          'Select a comparison for the same assessment, quantity and currency',
        );
      if (!comparisonEligibilityIsCurrent(run.result, exclusionFor))
        throw new ConflictException(
          'Eligibility has changed. Run a fresh comparison.',
        );
      const result = run.result as { recommended: string[] };
      if (result.recommended.length && !result.recommended.includes(type))
        selectionReason = requiredText(
          selectionReason,
          'reason for choosing another option',
          4000,
        );
    }
    if (type === 'RECYCLING' || type === 'DISPOSAL') {
      const waste = await tx.wasteRecord.create({
        data: {
          damageAssessmentId: assessment.id,
          inventoryStockId: stock.id,
          wasteType: type,
          quantity: amount,
          currency: currencyCode,
          estimatedCost,
          status: 'PENDING_APPROVAL',
          recordedById: actor,
          estimatedProceeds:
            type === 'RECYCLING'
              ? money(body.estimatedProceeds, 'Estimated proceeds')
              : null,
          reason: requiredText(body.reason, 'reason', 4000),
          handlingDetails: optionalText(
            body.handlingDetails,
            'handling details',
            4000,
          ),
          decisionRunId,
          selectionReason,
        },
        include: wasteApprovalInclude,
      });
      const approval = await requestWasteApproval(tx, notifications, waste);
      const event = await record('WASTE_PROPOSED', {
        operationId: waste.id,
        quantity: amount,
        details: { type },
      });
      await record('APPROVAL_REQUESTED', {
        operationId: approval.id,
        details: { wasteId: waste.id },
      });
      return event;
    }
    const recovery = await tx.materialRecovery.create({
      data: {
        damageAssessmentId: assessment.id,
        inventoryStockId: stock.id,
        recoveryType: type,
        quantity: amount,
        status: 'PROPOSED',
        currency: currencyCode,
        estimatedCost,
        proposedById: actor,
        intendedApplication:
          type === 'ALTERNATIVE_USE' ? assessment.alternativeApplication : null,
        notes: optionalText(body.notes, 'notes', 4000),
        decisionRunId,
        selectionReason,
      },
    });
    await notifyDamage(
      notifications,
      tx,
      scope,
      id,
      'DAMAGE_RECOVERY_PROPOSED',
      recovery.id,
      [p.approveRecovery],
    );
    return record('RECOVERY_PROPOSED', {
      operationId: recovery.id,
      quantity: amount,
      details: { type },
    });
  }

  const operationId = uuid(body.operationId, 'operationId');
  if (action === 'COMPLETE_WASTE' || action === 'CANCEL_WASTE')
    return applyWaste(
      tx,
      notifications,
      actor,
      context,
      source,
      action,
      operationId,
      body,
      record,
    );
  return applyRecovery(
    tx,
    notifications,
    actor,
    context,
    source,
    action,
    operationId,
    body,
    record,
  );
}

async function applyWaste(
  tx: Prisma.TransactionClient,
  notifications: NotificationsService,
  actor: string,
  { report, stock, scope }: Context,
  source: Source,
  action: 'COMPLETE_WASTE' | 'CANCEL_WASTE',
  operationId: string,
  body: ActionInput,
  record: RecordEvent,
) {
  const id = report.id;
  const operation = await tx.wasteRecord.findFirst({
    where: {
      id: operationId,
      inventoryStockId: stock.id,
      damageAssessment: { damageReportId: id },
    },
    include: { approvalRequest: true },
  });
  if (!operation) throw new NotFoundException('Waste operation not found');
  if (
    operation.status !== 'APPROVED' ||
    operation.approvalRequest?.status !== 'APPROVED' ||
    operation.approvalRequest.executionStatus !== 'EXECUTED' ||
    operation.approvalRequest.operationId !== operationId ||
    operation.approvalRequest.operationType !== 'DAMAGE_DISPOSAL'
  )
    throw new ConflictException(
      'An active approved disposal authorization is required',
    );
  if (action === 'CANCEL_WASTE') {
    const reason = requiredText(body.reason, 'reason', 4000);
    await tx.wasteRecord.update({
      where: { id: operationId },
      data: { status: 'CANCELLED' },
    });
    return record('WASTE_CANCELLED', { operationId, details: { reason } });
  }
  const hasEvidence = await tx.damageEvidence.count({
    where: { reportId: id, wasteId: operationId, stage: 'WASTE_COMPLETION' },
  });
  if (!hasEvidence)
    throw new ConflictException('Attach waste completion evidence first');
  requireCapacity(operation.quantity, source.held);
  await tx.damageReport.update({
    where: { id },
    data: { heldQuantity: { decrement: operation.quantity } },
  });
  const movementIds = await damageMovement(
    tx,
    stock,
    actor,
    operationId,
    operation.quantity,
    stockCondition(source.condition),
  );
  const actualCost = money(body.actualCost, 'Actual handling cost');
  await tx.wasteRecord.update({
    where: { id: operationId },
    data: {
      status: 'COMPLETED',
      actualCost,
      handlingCost: actualCost ?? operation.handlingCost,
      actualProceeds:
        operation.wasteType === 'RECYCLING'
          ? money(body.actualProceeds, 'Actual proceeds')
          : null,
      completedAt: new Date(),
      completedById: actor,
      handlingDetails: requiredText(
        body.handlingDetails,
        'completion details',
        4000,
      ),
    },
  });
  const event = await record('WASTE_COMPLETED', {
    quantity: operation.quantity,
    operationId,
    details: { movementIds },
  });
  await resolve(tx, notifications, id, actor, scope);
  await notifyDamage(
    notifications,
    tx,
    scope,
    id,
    'DAMAGE_WASTE_COMPLETED',
    operationId,
    [],
  );
  return event;
}

async function applyRecovery(
  tx: Prisma.TransactionClient,
  notifications: NotificationsService,
  actor: string,
  { report, stock, scope }: Context,
  source: Source,
  action: DamageAction,
  operationId: string,
  body: ActionInput,
  record: RecordEvent,
) {
  const id = report.id;
  const operation = await tx.materialRecovery.findFirst({
    where: {
      id: operationId,
      inventoryStockId: stock.id,
      damageAssessment: { damageReportId: id },
    },
    include: { damageAssessment: true },
  });
  if (!operation) throw new NotFoundException('Recovery operation not found');
  const assertEligible = () => {
    const exclusion = technicalExclusion(
      operation.recoveryType,
      operation.damageAssessment,
      stock.batch,
    );
    if (exclusion) throw new ConflictException(exclusion);
  };
  const transition = (data: Prisma.MaterialRecoveryUncheckedUpdateInput) =>
    tx.materialRecovery.update({ where: { id: operationId }, data });
  if (action === 'APPROVE_RECOVERY' || action === 'REJECT_RECOVERY') {
    if (operation.status !== 'PROPOSED')
      throw new ConflictException('Recovery is no longer awaiting approval');
    if (operation.proposedById === actor)
      throw new ForbiddenException(
        'The proposer cannot decide their own recovery',
      );
    if (action === 'APPROVE_RECOVERY') {
      assertEligible();
      await transition({ status: 'APPROVED', approvedById: actor });
    } else await transition({ status: 'REJECTED' });
    await notifyDamage(
      notifications,
      tx,
      scope,
      id,
      'DAMAGE_APPROVAL_RESULT',
      operationId,
      [p.propose],
    );
    return record(
      action === 'APPROVE_RECOVERY' ? 'RECOVERY_APPROVED' : 'RECOVERY_REJECTED',
      {
        operationId,
        details:
          action === 'REJECT_RECOVERY'
            ? { reason: requiredText(body.reason, 'reason', 4000) }
            : undefined,
      },
    );
  }
  if (action === 'CANCEL_RECOVERY') {
    if (
      !['PROPOSED', 'APPROVED', 'PROCESSING', 'VERIFIED'].includes(
        operation.status,
      )
    )
      throw new ConflictException('Recovery can no longer be cancelled');
    await transition({ status: 'CANCELLED' });
    return record('RECOVERY_CANCELLED', {
      operationId,
      details: { reason: requiredText(body.reason, 'reason', 4000) },
    });
  }
  if (action === 'START_RECOVERY') {
    if (operation.status !== 'APPROVED')
      throw new ConflictException('Approve recovery before starting it');
    assertEligible();
    await transition({ status: 'PROCESSING' });
    await notifyDamage(
      notifications,
      tx,
      scope,
      id,
      'DAMAGE_VERIFICATION_REQUIRED',
      operationId,
      [p.verifyRecovery],
    );
    return record('RECOVERY_STARTED', { operationId });
  }
  if (action === 'VERIFY_RECOVERY') {
    if (operation.status !== 'PROCESSING')
      throw new ConflictException('Start recovery before verification');
    const verifiedQuantity = quantity(
      body.quantity,
      'successful quantity',
      true,
    );
    requireCapacity(verifiedQuantity, operation.quantity);
    const verificationNotes = requiredText(
      body.verificationNotes,
      'technical verification findings',
      4000,
    );
    if (verifiedQuantity.gt(0)) {
      assertEligible();
      const hasEvidence = await tx.damageEvidence.count({
        where: { reportId: id, recoveryId: operationId, stage: 'VERIFICATION' },
      });
      if (!hasEvidence)
        throw new ConflictException(
          'Attach technical verification evidence first',
        );
    }
    await transition({
      status: verifiedQuantity.isZero() ? 'CANCELLED' : 'VERIFIED',
      verifiedById: actor,
      verifiedAt: new Date(),
      verifiedQuantity,
      verificationNotes,
    });
    return record(
      verifiedQuantity.isZero() ? 'RECOVERY_UNSUCCESSFUL' : 'RECOVERY_VERIFIED',
      { operationId, quantity: verifiedQuantity },
    );
  }
  if (
    operation.status !== 'VERIFIED' ||
    !operation.verifiedQuantity ||
    !operation.verifiedById ||
    !operation.approvedById
  )
    throw new ConflictException(
      'Technical verification and approval are required before completion',
    );
  assertEligible();
  assertLocationAcceptsActivity(stock.location);
  const recovered = operation.verifiedQuantity;
  requireCapacity(recovered, source.held);
  requireCapacity(recovered, stock[affectedField[source.condition]]);
  const actualCost = money(body.actualCost, 'Actual recovery cost');
  const movementIds: string[] = [];
  if (operation.recoveryType !== 'ALTERNATIVE_USE') {
    await tx.damageReport.update({
      where: { id },
      data: { heldQuantity: { decrement: recovered } },
    });
    movementIds.push(
      ...(await damageMovement(
        tx,
        stock,
        actor,
        operationId,
        recovered,
        stockCondition(source.condition),
        'usable',
      )),
    );
  }
  await transition({
    status: 'COMPLETED',
    completedAt: new Date(),
    completedById: actor,
    actualCost,
    recoveryCost: actualCost ?? operation.recoveryCost,
  });
  const event = await record('RECOVERY_COMPLETED', {
    operationId,
    quantity: recovered,
    details: {
      movementIds,
      restricted: operation.recoveryType === 'ALTERNATIVE_USE',
      notes: requiredText(body.notes, 'completion details', 4000),
    },
  });
  await resolve(tx, notifications, id, actor, scope);
  await notifyDamage(
    notifications,
    tx,
    scope,
    id,
    'DAMAGE_RECOVERY_COMPLETED',
    operationId,
    [],
  );
  return event;
}

async function resolve(
  tx: Prisma.TransactionClient,
  notifications: NotificationsService,
  id: string,
  actor: string,
  scope: PermissionScope,
) {
  const report = await tx.damageReport.findUniqueOrThrow({
    where: { id },
    include: {
      damageAssessments: {
        include: {
          materialRecoverys: { where: { status: 'COMPLETED' } },
          wasteRecords: { where: { status: 'COMPLETED' } },
        },
      },
    },
  });
  const processed = sum(
    report.damageAssessments.flatMap((row) => [
      ...row.materialRecoverys.map(
        (outcome) => outcome.verifiedQuantity ?? outcome.quantity,
      ),
      ...row.wasteRecords.map((outcome) => outcome.quantity),
    ]),
  );
  if (!processed.eq(report.reportedQuantity)) return;
  await tx.damageReport.update({ where: { id }, data: { status: 'RESOLVED' } });
  await damageEvent(tx, id, actor, 'RESOLVED', { quantity: processed });
  await notifyDamage(
    notifications,
    tx,
    scope,
    id,
    'DAMAGE_RESOLVED',
    'resolved',
    [],
  );
}
