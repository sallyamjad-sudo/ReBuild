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
} from './approval-permissions.js';
import {
  approvalOutcome,
  directAdjustmentPermissions,
  reconciliationPermissions,
} from './stock-adjustment.js';

const allAuthorities = operationTypes.flatMap(authorityCodes);
const workspaceCodes = [...approvalCodes, ...reconciliationPermissions];
const requestDetails = {
  ...requestInclude,
  requestedBy: { select: { firstName: true, lastName: true } },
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
    const locations = (code: string): Prisma.InventoryLocationWhereInput => {
      const scopes = stockLocationFilters(
        grants.filter((grant) => grant.code === code),
      );
      return scopes.length ? { OR: scopes } : { id: { in: [] } };
    };
    const at = (...codes: readonly string[]) => ({
      stockAdjustment: { location: { AND: codes.map(locations) } },
    });
    const mine: Prisma.ApprovalRequestWhereInput = {
      requestedById: actor,
      OR: [
        {
          AND: [
            at(...directAdjustmentPermissions),
            { stockAdjustment: { kind: 'DIRECT' } },
          ],
        },
        {
          AND: [
            at(...reconciliationPermissions),
            { stockAdjustment: { kind: 'RECONCILIATION' } },
          ],
        },
      ],
    };
    const history = at(p.read);
    const inbox: Prisma.ApprovalRequestWhereInput = {
      requestedById: { not: actor },
      status: { in: [...liveStatuses] },
      OR: allAuthorities.map((code) => ({
        ...at(p.decide, code),
        approvalStepInstances: {
          some: {
            status: 'ACTIVE',
            permissionCode: code,
            approvalStep: { requiredPermission: { code, isActive: true } },
            decisions: { none: { decidedById: actor } },
          },
        },
      })),
    };
    const skip: Prisma.ApprovalRequestWhereInput = {
      ...at(p.skip),
      status: { in: [...liveStatuses] },
      approvalStepInstances: {
        some: { status: 'ACTIVE', approvalStep: { isRequired: false } },
      },
    };
    const cancel: Prisma.ApprovalRequestWhereInput = {
      ...at(p.cancel),
      status: { in: [...liveStatuses] },
    };
    const actionScope: Prisma.ApprovalRequestWhereInput[] = acting
      ? [
          at(p.skip),
          at(p.cancel),
          ...allAuthorities.map((code) => ({
            ...at(p.decide, code),
            approvalStepInstances: { some: { permissionCode: code } },
          })),
        ]
      : [];
    return {
      engineManaged: true,
      operationType: 'STOCK_ADJUSTMENT',
      stockAdjustment: { isNot: null },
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
    const { scope, stock } = this.verifiedStock(request);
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
      operation: {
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
        locationName:
          stock.location.site?.name ?? stock.location.warehouse?.name,
        companyName: stock.location.company.name,
        projectId: scope.projectId,
        ...stock.inventoryStock.batch,
        movementIds: movements.map((item) => item.id),
      },
      capabilities: {
        canCancel: pending && this.has(grants, p.cancel, scope),
        canSkip:
          pending &&
          !!active &&
          !active.approvalStep.isRequired &&
          this.has(grants, p.skip, scope),
        canDecide:
          pending &&
          !!active &&
          authority?.isActive === true &&
          authority.code === active.permissionCode &&
          actor !== request.requestedById &&
          !active.decisions.some(
            (decision) => decision.decidedById === actor,
          ) &&
          this.has(grants, p.decide, scope) &&
          this.has(grants, authority.code, scope),
      },
    };
  }
}
