import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AuthorizationService,
  type PermissionScope,
} from '../auth/authorization.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { InventoryControlService } from '../inventory/inventory-control.service.js';
import {
  inventoryLocationScope,
  locationScopeRelations,
  stockLocationFilters,
} from '../inventory-locations/inventory-location-scope.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  calendarDate,
  choice,
  dateRange,
  fields,
  optionalText,
  pagination,
  requiredText,
  uuid,
} from '../projects/project-input.js';
import { serializable } from '../projects/project-policy.js';
import { StockMovementsService } from '../stock-movements/stock-movements.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import {
  logisticsPermissions,
  notifyApprovers,
} from '../transfer-logistics/logistics-authorization.js';
import { auditProject } from '../projects/project-audit.js';
import { actOnWasteApproval, verifiedWaste, wasteApprovalInclude } from '../damage-waste/damage-approval.js';
import { damagePermissions } from '../damage-waste/damage-rules.js';
import {
  isPending,
  liveStatuses,
  requestInclude,
  requestStatuses,
  transitionApproval,
  type ApprovalAction,
} from './approval-engine.js';
import {
  approvalCodes,
  approvalPermissions as p,
  authorityCodes,
  operationTypes,
  type OperationType,
} from './approval-permissions.js';
import {
  approvalOutcome,
  directAdjustmentPermissions,
  reconciliationPermissions,
} from './stock-adjustment.js';

const allAuthorities = operationTypes.flatMap(authorityCodes);
const workspaceCodes = [
  ...approvalCodes,
  ...reconciliationPermissions,
  logisticsPermissions.execute,
  damagePermissions.read,
  damagePermissions.propose,
];
const requestDetails = {
  ...requestInclude,
  wasteRecord: { include: wasteApprovalInclude },
  requestedBy: { select: { firstName: true, lastName: true } },
  transferLogistics: {
    include: {
      transfer: {
        include: {
          sourceLocation: { include: locationScopeRelations },
          destinationLocation: { include: locationScopeRelations },
          transferItems: {
            include: {
              batch: { include: { material: true } },
              reservation: { select: { requestItemId: true } },
            },
          },
        },
      },
    },
  },
  approvalStepInstances: {
    ...requestInclude.approvalStepInstances,
    include: {
      ...requestInclude.approvalStepInstances.include,
      decisions: {
        ...requestInclude.approvalStepInstances.include.decisions,
        include: { decidedBy: { select: { firstName: true, lastName: true } } },
      },
    },
  },
  stockAdjustment: {
    include: {
      location: {
        include: {
          ...locationScopeRelations,
          company: { select: { name: true } },
        },
      },
      inventoryStock: {
        select: {
          locationId: true,
          batch: {
            select: {
              batchCode: true,
              material: { select: { name: true, baseUnit: true } },
            },
          },
        },
      },
      movements: { select: { id: true }, orderBy: { id: 'asc' } },
    },
  },
} satisfies Prisma.ApprovalRequestInclude;

type Request = Prisma.ApprovalRequestGetPayload<{
  include: typeof requestDetails;
}>;
type Grants = Awaited<ReturnType<AuthorizationService['grants']>>;
type View = 'inbox' | 'mine' | 'history' | 'detail';

@Injectable()
export class ApprovalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthorizationService,
    private readonly movements: StockMovementsService,
    private readonly inventory: InventoryControlService,
    private readonly notifications: NotificationsService,
  ) {}

  async context(actor: string) {
    return this.prisma.$transaction(
      async (tx) => {
        const grants = await this.auth.grants(actor, workspaceCodes, tx);
        const companies = await tx.company.findMany({
          where: { id: { in: grants.map(({ companyId }) => companyId) } },
          select: { id: true, name: true },
          orderBy: { name: 'asc' },
        });
        const permissions = await tx.permission.findMany({
          where: { code: { in: allAuthorities }, isActive: true },
          select: { id: true, code: true, description: true },
          orderBy: { code: 'asc' },
        });
        return {
          companies: companies.map((company) => ({
            ...company,
            canManage: this.has(grants, p.workflowManage, {
              companyId: company.id,
            }),
            canReadWorkflows: [p.workflowRead, p.workflowManage].some((code) =>
              this.has(grants, code, { companyId: company.id }),
            ),
          })),
          canReadHistory: grants.some((grant) => grant.code === p.read),
          operationTypes,
          permissions: permissions.map((permission) => ({
            ...permission,
            operationType: operationTypes.find((operation) =>
              authorityCodes(operation).includes(permission.code),
            ),
          })),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async list(
    actor: string,
    view: Exclude<View, 'detail'>,
    query: Record<string, unknown>,
  ) {
    const { page, pageSize, skip } = pagination(query);
    const companyId =
      query.companyId === undefined
        ? undefined
        : uuid(query.companyId, 'company');
    const operationType =
      query.operationType === undefined
        ? undefined
        : choice(query.operationType, 'operation type', operationTypes);
    const status =
      query.status === undefined
        ? undefined
        : choice(query.status, 'status', requestStatuses);
    const from =
      query.from === undefined
        ? undefined
        : calendarDate(query.from, 'from date');
    const to =
      query.to === undefined ? undefined : calendarDate(query.to, 'to date');
    dateRange(from, to);
    if (to) to.setUTCDate(to.getUTCDate() + 1);
    return this.prisma.$transaction(
      async (tx) => {
        const grants = await this.auth.grants(
          actor,
          workspaceCodes,
          tx,
          companyId,
        );
        const where: Prisma.ApprovalRequestWhereInput = {
          AND: [
            this.visible(actor, grants, view),
            {
              workflow: { companyId },
              operationType,
              status,
              requestedAt: { gte: from, lt: to },
            },
          ],
        };
        const [items, total] = await Promise.all([
          tx.approvalRequest.findMany({
            where,
            skip,
            take: pageSize,
            include: requestDetails,
            orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
          }),
          tx.approvalRequest.count({ where }),
        ]);
        return {
          page,
          pageSize,
          total,
          items: items.map((row) => this.present(row, actor, grants)),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async detail(actor: string, id: string) {
    return this.prisma.$transaction(
      async (tx) => {
        const { request, grants } = await this.load(tx, actor, id);
        return this.present(request, actor, grants);
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async act(
    actor: string,
    id: string,
    type: 'decision' | 'skip' | 'cancel',
    input: unknown,
  ) {
    const body = fields(
      input,
      type === 'decision'
        ? ['decision', 'stepId', 'reason']
        : type === 'skip'
          ? ['stepId', 'reason']
          : ['reason'],
    );
    let action: ApprovalAction;
    if (type === 'decision') {
      const decision = choice(body.decision, 'decision', [
        'APPROVED',
        'REJECTED',
      ]);
      action = {
        type: decision,
        stepId: uuid(body.stepId, 'stage'),
        reason:
          decision === 'REJECTED'
            ? requiredText(body.reason, 'reason', 1000)
            : optionalText(body.reason, 'comment', 1000),
      };
    } else if (type === 'skip') {
      action = {
        type: 'SKIPPED',
        stepId: uuid(body.stepId, 'stage'),
        reason: requiredText(body.reason, 'reason', 1000),
      };
    } else {
      action = {
        type: 'CANCELLED',
        reason: requiredText(body.reason, 'reason', 1000),
      };
    }
    return serializable(this.prisma, async (tx) => {
      const { request } = await this.load(tx, actor, id, true);
      if (request.operationType === 'TRANSFER')
        return {
          ...approvalOutcome(
            await this.actOnTransfer(tx, request, actor, action),
          ),
          operationType: 'TRANSFER' as const,
        };
      if (request.operationType === 'DAMAGE_DISPOSAL')
        return {
          ...approvalOutcome(await actOnWasteApproval(
            tx, this.auth, this.notifications, request, request.wasteRecord, actor, action,
          )),
          operationType: 'DAMAGE_DISPOSAL' as const,
        };
      const { scope, stock } = this.verifiedStock(request);
      const result = await transitionApproval(
        tx,
        this.auth,
        request,
        {
          type: 'STOCK_ADJUSTMENT',
          id: stock.id,
          requesterId: stock.requestedById,
          scopes: [scope],
        },
        {
          prepare: () =>
            stock.kind === 'DIRECT'
              ? this.movements.prepareApprovedAdjustment(tx, stock)
              : this.inventory.prepareApprovedReconciliation(tx, stock),
          close: () =>
            tx.stockAdjustmentRequest.update({
              where: { id: stock.id },
              data: { isOpen: false },
            }),
        },
        actor,
        action,
      );
      return approvalOutcome(result);
    });
  }

  private has(grants: Grants, code: string, scope: PermissionScope) {
    return grants.some(
      (grant) => grant.code === code && this.auth.applies(grant, scope),
    );
  }

  private visible(
    actor: string,
    grants: Grants,
    view: View,
    acting = false,
  ): Prisma.ApprovalRequestWhereInput {
    const supported = ['STOCK_ADJUSTMENT', 'TRANSFER', 'DAMAGE_DISPOSAL'] as const;
    const grantedCodes = new Set(grants.map(grant => grant.code));
    const authorities = supported.flatMap(operation =>
      authorityCodes(operation).filter(code => grantedCodes.has(code)).map(code => ({ operation, code })),
    );
    const at = (
      operations: readonly OperationType[], ...codes: readonly string[]
    ): Prisma.ApprovalRequestWhereInput => {
      if (codes.some(code => !grantedCodes.has(code))) return { id: { in: [] } };
      const location = { AND: codes.map(code => ({
        OR: stockLocationFilters(grants.filter(grant => grant.code === code)),
      })) };
      return {
        OR: operations.map(operationType => {
          if (operationType === 'STOCK_ADJUSTMENT') return { operationType, stockAdjustment: { location } };
          if (operationType === 'TRANSFER') return {
            operationType, transferLogistics: { transfer: { sourceLocation: location, destinationLocation: location } },
          };
          return { operationType, wasteRecord: { inventoryStock: { location } } };
        }),
      };
    };
    const mine: Prisma.ApprovalRequestWhereInput = {
      requestedById: actor,
      OR: [
        at(['DAMAGE_DISPOSAL'], damagePermissions.read, damagePermissions.propose),
        {
          AND: [
            at(['STOCK_ADJUSTMENT'], ...directAdjustmentPermissions),
            { stockAdjustment: { kind: 'DIRECT' } },
          ],
        },
        {
          AND: [
            at(['STOCK_ADJUSTMENT'], ...reconciliationPermissions),
            { stockAdjustment: { kind: 'RECONCILIATION' } },
          ],
        },
        at(['TRANSFER'], logisticsPermissions.execute),
      ],
    };
    const history = at(supported, p.read);
    const inbox: Prisma.ApprovalRequestWhereInput = authorities.length && grantedCodes.has(p.decide) ? {
      requestedById: { not: actor },
      status: { in: [...liveStatuses] },
      OR: authorities.map(({ operation, code }) => ({
        ...at([operation], p.decide, code),
        approvalStepInstances: {
          some: {
            status: 'ACTIVE',
            permissionCode: code,
            approvalStep: { requiredPermission: { code, isActive: true } },
            decisions: { none: { decidedById: actor } },
          },
        },
      })),
    } : { id: { in: [] } };
    const skip: Prisma.ApprovalRequestWhereInput = {
      ...at(supported, p.skip),
      status: { in: [...liveStatuses] },
      approvalStepInstances: {
        some: { status: 'ACTIVE', approvalStep: { isRequired: false } },
      },
    };
    const cancel: Prisma.ApprovalRequestWhereInput = {
      ...at(supported, p.cancel),
      status: { in: [...liveStatuses] },
    };
    const actionScope: Prisma.ApprovalRequestWhereInput[] = acting
      ? [
          at(supported, p.skip),
          at(supported, p.cancel),
          ...authorities.map(({ operation, code }) => ({
            ...at([operation], p.decide, code),
            approvalStepInstances: { some: { permissionCode: code } },
          })),
        ]
      : [];
    return {
      engineManaged: true,
      OR:
        view === 'mine'
          ? [mine, { requestedById: actor, ...history }]
          : view === 'history'
            ? [history]
            : view === 'inbox'
              ? [inbox, skip]
              : [mine, history, inbox, skip, cancel, ...actionScope],
    };
  }

  private async load(
    tx: Prisma.TransactionClient,
    actor: string,
    id: string,
    acting = false,
  ) {
    const grants = await this.auth.grants(actor, workspaceCodes, tx);
    const request = await tx.approvalRequest.findFirst({
      where: { id, ...this.visible(actor, grants, 'detail', acting) },
      include: requestDetails,
    });
    if (!request) throw new NotFoundException('Approval request not found');
    return { request, grants };
  }

  private verifiedStock(request: Request) {
    const stock = request.stockAdjustment;
    if (
      !stock ||
      stock.id !== request.operationId ||
      stock.companyId !== request.workflow.companyId ||
      stock.companyId !== stock.location.companyId ||
      stock.inventoryStock.locationId !== stock.locationId ||
      stock.requestedById !== request.requestedById
    )
      throw new NotFoundException('Approval request not found');
    try {
      return { scope: inventoryLocationScope(stock.location), stock };
    } catch (error) {
      if (error instanceof ForbiddenException)
        throw new NotFoundException('Approval request not found');
      throw error;
    }
  }

  private present(request: Request, actor: string, grants: Grants) {
    const logistics =
      request.operationType === 'TRANSFER'
        ? this.verifiedTransfer(request)
        : null;
    const waste = request.operationType === 'DAMAGE_DISPOSAL'
      ? verifiedWaste(request, request.wasteRecord)
      : null;
    const stockOperation = logistics || waste ? null : this.verifiedStock(request);
    const scopes = logistics?.scopes ?? [waste?.scope ?? stockOperation!.scope];
    const allowed = (code: string) =>
      scopes.every((scope) => this.has(grants, code, scope));
    const stages = request.approvalStepInstances.map((step) => {
      const { approvalStep, decisions, ...stage } = step;
      return {
        ...stage,
        name: approvalStep.name,
        isRequired: approvalStep.isRequired,
        decisions,
        approvedCount: decisions.filter(
          (decision) => decision.decision === 'APPROVED',
        ).length,
      };
    });
    const active = request.approvalStepInstances.find(
      (step) =>
        step.status === 'ACTIVE' && step.stepOrder === request.currentStepOrder,
    );
    const authority = active?.approvalStep.requiredPermission;
    const pending = isPending(request.status);
    const {
      id,
      workflow,
      requestedById,
      operationType,
      status,
      requestedAt,
      currentStepOrder,
      completedAt,
      executionStatus,
      executedAt,
      failureReason,
      resolutionReason,
      resolvedById,
    } = request;
    return {
      id,
      workflow,
      requestedById,
      requestedBy: request.requestedBy,
      operationType,
      status,
      requestedAt,
      currentStepOrder,
      completedAt,
      executionStatus,
      executedAt,
      failureReason,
      resolutionReason,
      resolvedById,
      stages,
      operation: logistics
        ? {
            id: logistics.transfer.id,
            kind: 'TRANSFER',
            quantity: logistics.line.plannedQuantity,
            batchCode: logistics.line.batch.batchCode,
            material: logistics.line.batch.material,
            locationName:
              logistics.transfer.sourceLocation.site?.name ??
              logistics.transfer.sourceLocation.warehouse?.name,
            destinationName: logistics.transfer.destinationLocation.site?.name,
            shipmentHref:
              '/transfer-logistics/' +
              logistics.line.reservation.requestItemId +
              '?shipment=' +
              logistics.transfer.id,
          }
        : waste ? {
            id: waste.waste.id,
            kind: 'DAMAGE_DISPOSAL' as const,
            wasteType: waste.waste.wasteType,
            material: waste.waste.inventoryStock.batch.material,
            batchCode: waste.waste.inventoryStock.batch.batchCode,
            locationName: waste.waste.inventoryStock.location.site?.name ??
              waste.waste.inventoryStock.location.warehouse?.name,
            quantity: waste.waste.quantity,
            reason: waste.waste.reason,
            reportHref: '/damage-waste/' + waste.report.id,
            status: waste.waste.status,
          } : this.presentStock(stockOperation!),
      capabilities: {
        canCancel: pending && allowed(p.cancel),
        canSkip:
          pending &&
          !!active &&
          !active.approvalStep.isRequired &&
          allowed(p.skip),
        canDecide:
          pending &&
          !!active &&
          authority?.isActive === true &&
          authority.code === active.permissionCode &&
          actor !== request.requestedById &&
          !active.decisions.some(
            (decision) => decision.decidedById === actor,
          ) &&
          allowed(p.decide) &&
          allowed(authority.code),
      },
    };
  }

  private presentStock({
    stock,
    scope,
  }: ReturnType<ApprovalsService['verifiedStock']>) {
    const {
      inventoryStockId,
      locationId,
      kind,
      reason,
      quantity,
      condition,
      subtract,
      expectedRevision,
      originalBalances,
      targetBalances,
      inspectionId,
      movements,
    } = stock;
    return {
      id: stock.id,
      kind,
      inventoryStockId,
      locationId,
      reason,
      quantity,
      condition,
      subtract,
      expectedRevision: expectedRevision.toString(),
      originalBalances,
      targetBalances,
      inspectionId,
      locationName: stock.location.site?.name ?? stock.location.warehouse?.name,
      companyName: stock.location.company.name,
      projectId: scope.projectId,
      ...stock.inventoryStock.batch,
      movementIds: movements.map((item) => item.id),
    };
  }

  private verifiedTransfer(request: Request) {
    const transfer = request.transferLogistics?.transfer;
    const line = transfer?.transferItems[0];
    if (
      !transfer ||
      !line ||
      transfer.id !== request.operationId ||
      transfer.companyId !== request.workflow.companyId
    )
      throw new NotFoundException('Approval request not found');
    const scopes = [
      inventoryLocationScope(transfer.sourceLocation),
      inventoryLocationScope(transfer.destinationLocation),
    ];
    if (scopes.some((scope) => scope.companyId !== transfer.companyId))
      throw new NotFoundException('Approval request not found');
    return { transfer, line, scopes };
  }

  private async actOnTransfer(
    tx: Prisma.TransactionClient,
    request: Request,
    actor: string,
    action: ApprovalAction,
  ) {
    const { transfer, line, scopes } = this.verifiedTransfer(request);
    const operation = {
      type: 'TRANSFER' as const,
      id: transfer.id,
      requesterId: request.requestedById,
      scopes,
    };
    const result = await transitionApproval(
      tx,
      this.auth,
      request,
      operation,
      {
        prepare: async () => {
          for (const scope of scopes)
            await this.auth.assertPermission(
              request.requestedById,
              logisticsPermissions.execute,
              scope,
              tx,
            );
          return async () => ({});
        },
        close: async () => {},
      },
      actor,
      action,
    );
    if (result.currentStepOrder !== null) {
      if (result.currentStepOrder !== request.currentStepOrder)
        await notifyApprovers(this.notifications, tx, scopes, result);
      return result;
    }
    const approved =
      result.status === 'APPROVED' && result.executionStatus === 'EXECUTED';
    const status = approved
      ? 'APPROVED'
      : result.status === 'CANCELLED'
        ? 'CANCELLED'
        : 'REJECTED';
    await tx.transfer.update({
      where: { id: transfer.id },
      data: { status, approvedAt: approved ? new Date() : undefined },
    });
    await tx.transferLogisticsEvent.create({
      data: { transferId: transfer.id, actorUserId: actor, type: status },
    });
    for (const projectId of new Set(scopes.map((scope) => scope.projectId)))
      await auditProject(tx, {
        companyId: transfer.companyId,
        projectId,
        actorUserId: actor,
        entityType: 'Transfer',
        entityId: transfer.id,
        action: 'TRANSFER_' + status,
        before: { status: transfer.status },
        after: { status, approvalRequestId: result.id },
      });
    await this.notifications.enqueue(tx, {
      companyId: transfer.companyId,
      eventType: approved
        ? 'TRANSFER_APPROVED'
        : status === 'CANCELLED'
          ? 'TRANSFER_CANCELLED'
          : 'TRANSFER_REJECTED',
      eventKey: transfer.id + ':approval:' + status,
      resourceType: 'TRANSFER',
      resourceId: transfer.id,
      requestItemId: line.reservation.requestItemId,
      recipientIds: [request.requestedById, transfer.requestedById],
    });
    if (status !== 'APPROVED' && request.transferLogistics?.driverId)
      await this.notifications.enqueue(tx, {
        companyId: transfer.companyId,
        eventType: 'TRANSFER_CANCELLED',
        eventKey: transfer.id + ':driver:cancelled',
        resourceType: 'DRIVER',
        resourceId: transfer.id,
        recipientIds: [request.transferLogistics.driverId],
      });
    return result;
  }
}
