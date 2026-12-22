import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuthorizationService } from '../auth/authorization.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type {
  CreatePurchaseOrderDto,
  CreatePurchaseRequestDto,
  PurchaseOrderTransitionDto,
  PurchaseRequestTransitionDto,
} from './project-fulfillment.dto.js';
import {
  ProjectWorkflowService,
  type ProjectScope,
} from './project-workflow.service.js';

const activeRequests: Prisma.PurchaseRequestWhereInput = {
  status: { notIn: ['REJECTED', 'CANCELLED'] },
};
const activeOrders: Prisma.PurchaseOrderWhereInput = {
  status: { not: 'CANCELLED' },
};
const zero = new Prisma.Decimal(0);

@Injectable()
export class ProcurementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workflow: ProjectWorkflowService,
    private readonly authorization: AuthorizationService,
  ) {}

  async listRequests(projectId: string, userId: string) {
    const scope = await this.workflow.scope(
      projectId,
      userId,
      'procurement.read',
    );
    return this.prisma.purchaseRequest.findMany({
      where: scope,
      include: { purchaseRequestItems: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
  }

  async listOrders(projectId: string, userId: string) {
    const scope = await this.workflow.scope(
      projectId,
      userId,
      'procurement.read',
    );
    return this.prisma.purchaseOrder.findMany({
      where: scope,
      include: { purchaseOrderItems: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
  }

  async linkRequestItem(
    projectId: string,
    userId: string,
    demandId: string,
    requestItemId: string,
  ) {
    const scope = await this.workflow.scope(
      projectId,
      userId,
      'procurement.write',
    );
    return this.workflow.transaction(async (tx) => {
      const demand = await this.openDemand(tx, scope, demandId);
      const requestItem = await tx.materialRequestItem.findFirst({
        where: {
          id: requestItemId,
          materialId: demand.materialId,
          unit: demand.material.baseUnit,
          request: {
            ...scope,
            status: { in: ['SUBMITTED', 'PARTIALLY_FULFILLED'] },
          },
        },
      });
      if (
        !requestItem ||
        demand.source !== 'BOQ' ||
        !requestItem.requestedQuantity.eq(demand.requiredQuantity)
      )
        throw new BadRequestException(
          'Link requires a submitted request item matching the approved BOQ material, unit and quantity',
        );
      if (demand.requestItemId === requestItemId) return demand;
      if (
        demand.requestItemId ||
        demand.fulfilledQuantity.gt(0) ||
        (await tx.purchaseRequestItem.findFirst({
          where: { demandId, purchaseRequest: activeRequests },
          select: { id: true },
        })) ||
        (await tx.materialDemand.findFirst({
          where: { requestItemId, id: { not: demandId } },
          select: { id: true },
        }))
      )
        throw new ConflictException(
          'Request or demand already linked, fulfilled, or in procurement',
        );
      const linked = await tx.materialDemand.update({
        where: { id: demandId },
        data: { requestItemId },
      });
      await this.workflow.audit(
        tx,
        scope,
        userId,
        'procurement.demand.link-request',
        'MaterialDemand',
        demandId,
      );
      return linked;
    });
  }
  async createRequest(
    projectId: string,
    userId: string,
    input: CreatePurchaseRequestDto,
  ) {
    const scope = await this.workflow.scope(
      projectId,
      userId,
      'procurement.write',
    );
    if (input.optimizationOptionLineId) {
      await this.authorization.assertPermission(
        userId,
        'optimization.read',
        scope,
      );
      await this.authorization.assertPermission(userId, 'optimization.read', {
        companyId: scope.companyId,
      });
    }
    const quantity = this.positive(input.quantity);
    return this.workflow.transaction(async (tx) => {
      const demand = await this.openDemand(tx, scope, input.demandId);
      await this.checkDemandBalance(tx, demand, quantity);
      if (input.optimizationOptionLineId) {
        const line = await tx.optimizationOptionLine.findFirst({
          where: {
            id: input.optimizationOptionLineId,
            sourceType: 'SUPPLIER_OFFER',
            supplierMaterialOffer: {
              materialId: demand.materialId,
              supplier: { companyId: scope.companyId },
            },
            optimizationOption: {
              optimizationRun: {
                companyId: scope.companyId,
                status: 'COMPLETED',
                requestItemId: demand.requestItemId ?? undefined,
                requestItem: { materialId: demand.materialId, request: scope },
              },
            },
          },
        });
        if (!demand.requestItemId || !line)
          throw new BadRequestException(
            'Optimization purchase line must match the demand request item',
          );
        const used = await tx.purchaseRequestItem.aggregate({
          where: {
            optimizationOptionLineId: line.id,
            purchaseRequest: activeRequests,
          },
          _sum: { requestedQuantity: true },
        });
        if (
          (used._sum.requestedQuantity ?? zero).plus(quantity).gt(line.quantity)
        )
          throw new ConflictException(
            'Quantity exceeds the advisory purchase line',
          );
      }
      const request = await tx.purchaseRequest.create({
        data: {
          ...scope,
          requestedById: userId,
          status: 'DRAFT',
          requiredByDate: demand.requiredByDate,
          justification: input.justification,
          clientReference: input.clientReference,
          purchaseRequestItems: {
            create: {
              materialId: demand.materialId,
              demandId: demand.id,
              requestedQuantity: quantity,
              unit: demand.material.baseUnit,
              optimizationOptionLineId: input.optimizationOptionLineId,
            },
          },
        },
        include: { purchaseRequestItems: true },
      });
      await this.workflow.audit(
        tx,
        scope,
        userId,
        'procurement.request.create',
        'PurchaseRequest',
        request.id,
        request.status,
      );
      return request;
    });
  }

  async transitionRequest(
    projectId: string,
    id: string,
    userId: string,
    status: PurchaseRequestTransitionDto['status'],
  ) {
    const permission =
      status === 'APPROVED' || status === 'REJECTED'
        ? 'procurement.approve'
        : 'procurement.write';
    const scope = await this.workflow.scope(projectId, userId, permission);
    return this.workflow.transaction(async (tx) => {
      const request = await tx.purchaseRequest.findFirst({
        where: { id, ...scope },
        include: { purchaseRequestItems: true },
      });
      if (!request) throw new NotFoundException('Purchase request not found');
      const valid =
        (request.status === 'DRAFT' && status === 'PENDING_APPROVAL') ||
        (request.status === 'PENDING_APPROVAL' &&
          (status === 'APPROVED' || status === 'REJECTED')) ||
        (['DRAFT', 'PENDING_APPROVAL', 'APPROVED'].includes(request.status) &&
          status === 'CANCELLED');
      if (!valid)
        throw new ConflictException('Invalid purchase request transition');
      if (
        status === 'CANCELLED' &&
        (await tx.purchaseOrderItem.findFirst({
          where: {
            purchaseRequestItem: { purchaseRequestId: id },
            purchaseOrder: activeOrders,
          },
          select: { id: true },
        }))
      )
        throw new ConflictException(
          'Cancel active orders before cancelling this request',
        );
      if (status === 'APPROVED')
        await this.checkConfiguredApproval(tx, scope, id);
      if (status === 'APPROVED' || status === 'PENDING_APPROVAL') {
        if (!request.purchaseRequestItems.length)
          throw new ConflictException('Purchase request has no lines');
        for (const line of request.purchaseRequestItems) {
          const demand = await this.openDemand(tx, scope, line.demandId);
          await this.checkDemandBalance(tx, demand, zero);
        }
      }
      const updated = await tx.purchaseRequest.update({
        where: { id },
        data: { status },
      });
      await this.workflow.audit(
        tx,
        scope,
        userId,
        'procurement.request.transition',
        'PurchaseRequest',
        id,
        status,
      );
      return updated;
    });
  }

  async createOrder(
    projectId: string,
    userId: string,
    input: CreatePurchaseOrderDto,
  ) {
    const scope = await this.orderScope(projectId, userId, 'procurement.order');
    const quantity = this.positive(input.quantity);
    return this.workflow.transaction(async (tx) => {
      const line = await this.approvedRequestLine(
        tx,
        scope,
        input.purchaseRequestItemId,
      );
      const quote = await this.availableQuote(
        tx,
        scope,
        line.materialId,
        line.unit,
        input.supplierCommitmentId,
      );
      if (
        line.optimizationOptionLineId &&
        line.optimizationOptionLine?.supplierCommitmentId !== quote.id
      )
        throw new BadRequestException(
          'Quotation commitment differs from the selected advisory source',
        );
      await this.checkOrderBalance(
        tx,
        line.id,
        line.requestedQuantity,
        quote.id,
        quote.remainingQuantity,
        quantity,
      );
      this.checkQuoteQuantity(quantity, quote);
      const expectedDeliveryDate = input.expectedDeliveryDate
        ? new Date(input.expectedDeliveryDate)
        : undefined;
      this.checkDeliveryDate(expectedDeliveryDate, quote.readyAt);
      const order = await tx.purchaseOrder.create({
        data: {
          ...scope,
          supplierId: quote.quotation.offer.supplierId,
          orderNumber: input.orderNumber,
          status: 'DRAFT',
          currencyCode: quote.quotation.currencyCode,
          expectedDeliveryDate,
          purchaseOrderItems: {
            create: {
              supplierCommitmentId: quote.id,
              purchaseRequestItemId: line.id,
              materialId: line.materialId,
              unit: line.unit,
              orderedQuantity: quantity,
              unitPrice: quote.quotation.unitPrice,
            },
          },
        },
        include: { purchaseOrderItems: true },
      });
      await this.workflow.audit(
        tx,
        scope,
        userId,
        'procurement.order.prepare',
        'PurchaseOrder',
        order.id,
        'DRAFT',
      );
      return order;
    });
  }

  async transitionOrder(
    projectId: string,
    id: string,
    userId: string,
    status: PurchaseOrderTransitionDto['status'],
  ) {
    const scope = await this.orderScope(
      projectId,
      userId,
      status === 'ISSUED' ? 'procurement.issue' : 'procurement.order',
    );
    return this.workflow.transaction(async (tx) => {
      const order = await tx.purchaseOrder.findFirst({
        where: { id, ...scope },
        include: { purchaseOrderItems: true },
      });
      if (!order) throw new NotFoundException('Purchase order not found');
      if (order.status !== 'DRAFT')
        throw new ConflictException(
          'Only draft purchase orders can change status here',
        );
      if (status === 'ISSUED') {
        if (order.purchaseOrderItems.length !== 1)
          throw new ConflictException(
            'Issuance requires a single validated procurement line',
          );
        const item = order.purchaseOrderItems[0];
        const line = await this.approvedRequestLine(
          tx,
          scope,
          item.purchaseRequestItemId,
        );
        const quote = await this.availableQuote(
          tx,
          scope,
          line.materialId,
          line.unit,
          item.supplierCommitmentId,
        );
        if (
          item.materialId !== line.materialId ||
          item.unit !== line.unit ||
          quote.quotation.currencyCode !== order.currencyCode ||
          quote.quotation.offer.supplierId !== order.supplierId ||
          !quote.quotation.unitPrice.eq(item.unitPrice) ||
          (line.optimizationOptionLineId &&
            line.optimizationOptionLine?.supplierCommitmentId !== quote.id)
        )
          throw new ConflictException(
            'Quotation or request changed; prepare a new draft',
          );
        await this.checkOrderBalance(
          tx,
          line.id,
          line.requestedQuantity,
          quote.id,
          quote.remainingQuantity,
          zero,
        );
        this.checkQuoteQuantity(item.orderedQuantity, quote);
        this.checkDeliveryDate(order.expectedDeliveryDate, quote.readyAt);
      }
      const updated = await tx.purchaseOrder.update({
        where: { id },
        data: {
          status,
          issuedAt: status === 'ISSUED' ? new Date() : undefined,
        },
      });
      if (status === 'ISSUED') {
        const lineId = order.purchaseOrderItems[0].purchaseRequestItemId!;
        const line = await tx.purchaseRequestItem.findUniqueOrThrow({
          where: { id: lineId },
          include: {
            purchaseRequest: { include: { purchaseRequestItems: true } },
          },
        });
        const request = line.purchaseRequest;
        let complete = true;
        for (const requestLine of request.purchaseRequestItems) {
          const issued = await tx.purchaseOrderItem.aggregate({
            where: {
              purchaseRequestItemId: requestLine.id,
              purchaseOrder: {
                status: { in: ['ISSUED', 'PARTIALLY_RECEIVED', 'RECEIVED'] },
              },
            },
            _sum: { orderedQuantity: true },
          });
          if (
            (issued._sum.orderedQuantity ?? zero).lt(
              requestLine.requestedQuantity,
            )
          )
            complete = false;
        }
        if (complete) {
          await tx.purchaseRequest.update({
            where: { id: request.id },
            data: { status: 'ORDERED' },
          });
          await this.workflow.audit(
            tx,
            scope,
            userId,
            'procurement.request.ordered',
            'PurchaseRequest',
            request.id,
            'ORDERED',
          );
        }
      }
      await this.workflow.audit(
        tx,
        scope,
        userId,
        'procurement.order.transition',
        'PurchaseOrder',
        id,
        status,
      );
      return updated;
    });
  }

  private async checkConfiguredApproval(
    tx: Prisma.TransactionClient,
    scope: ProjectScope,
    requestId: string,
  ) {
    const workflows = await tx.approvalWorkflow.findMany({
      where: {
        companyId: scope.companyId,
        operationType: 'PROCUREMENT',
        isActive: true,
      },
      select: { id: true },
    });
    for (const workflow of workflows) {
      const approval = await tx.approvalRequest.findFirst({
        where: {
          workflowId: workflow.id,
          operationType: 'PROCUREMENT',
          operationId: requestId,
        },
        orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
        select: { status: true, completedAt: true },
      });
      if (approval?.status !== 'APPROVED' || !approval.completedAt)
        throw new ConflictException(
          'Configured procurement workflow approval is required',
        );
    }
  }
  private async openDemand(
    tx: Prisma.TransactionClient,
    scope: ProjectScope,
    id: string | null,
  ) {
    if (!id) throw new ConflictException('Demand reference is required');
    const demand = await tx.materialDemand.findFirst({
      where: { id, ...scope, status: { in: ['OPEN', 'PARTIALLY_FULFILLED'] } },
      include: {
        material: true,
        boqItem: { include: { boq: true } },
        requestItem: { include: { request: true } },
      },
    });
    if (
      !demand ||
      !demand.material.isActive ||
      (demand.source === 'BOQ' &&
        (demand.boqItem?.boq.status !== 'APPROVED' ||
          demand.boqItem.boq.projectId !== scope.projectId ||
          demand.boqItem.materialId !== demand.materialId ||
          demand.boqItem.unit !== demand.material.baseUnit)) ||
      (demand.source === 'MATERIAL_REQUEST' &&
        (!demand.requestItem ||
          demand.requestItem.request.companyId !== scope.companyId ||
          demand.requestItem.request.projectId !== scope.projectId ||
          !['SUBMITTED', 'PARTIALLY_FULFILLED'].includes(
            demand.requestItem.request.status,
          ) ||
          demand.requestItem.materialId !== demand.materialId ||
          demand.requestItem.unit !== demand.material.baseUnit))
    )
      throw new BadRequestException(
        'Open demand with a valid project requirement is required',
      );
    return demand;
  }

  private async checkDemandBalance(
    tx: Prisma.TransactionClient,
    demand: {
      id: string;
      requiredQuantity: Prisma.Decimal;
      fulfilledQuantity: Prisma.Decimal;
    },
    extra: Prisma.Decimal,
  ) {
    const requested = await tx.purchaseRequestItem.aggregate({
      where: { demandId: demand.id, purchaseRequest: activeRequests },
      _sum: { requestedQuantity: true },
    });
    if (
      (requested._sum.requestedQuantity ?? zero)
        .plus(demand.fulfilledQuantity)
        .plus(extra)
        .gt(demand.requiredQuantity)
    )
      throw new ConflictException('Procurement exceeds remaining demand');
  }

  private async orderScope(
    projectId: string,
    userId: string,
    permission: string,
  ) {
    const scope = await this.workflow.scope(projectId, userId, permission);
    await this.authorization.assertPermission(userId, permission, {
      companyId: scope.companyId,
    });
    return scope;
  }

  private async approvedRequestLine(
    tx: Prisma.TransactionClient,
    scope: ProjectScope,
    id: string | null,
  ) {
    if (!id) throw new ConflictException('Purchase request line is required');
    const line = await tx.purchaseRequestItem.findFirst({
      where: { id, purchaseRequest: { ...scope, status: 'APPROVED' } },
      include: { optimizationOptionLine: true },
    });
    if (!line)
      throw new BadRequestException('Approved purchase request line required');
    const demand = await this.openDemand(tx, scope, line.demandId);
    if (
      demand.materialId !== line.materialId ||
      demand.material.baseUnit !== line.unit
    )
      throw new ConflictException(
        'Purchase request material or unit differs from demand',
      );
    await this.checkDemandBalance(tx, demand, zero);
    await this.checkConfiguredApproval(tx, scope, line.purchaseRequestId);
    return line;
  }

  private async availableQuote(
    tx: Prisma.TransactionClient,
    scope: ProjectScope,
    materialId: string,
    unit: string,
    id: string | null,
  ) {
    if (!id) throw new ConflictException('Supplier commitment is required');
    const now = new Date();
    const quote = await tx.supplierQuantityCommitment.findFirst({
      where: {
        id,
        expiresAt: { gt: now },
        confirmedAt: { lte: now },
        revokedAt: null,
        remainingQuantity: { gt: 0 },
        quotation: {
          unit,
          approvedAt: { lte: now },
          approvedById: { not: null },
          revokedAt: null,
          validFrom: { lte: now },
          validUntil: { gt: now },
          offer: {
            materialId,
            isActive: true,
            supplier: { companyId: scope.companyId, status: 'ACTIVE' },
          },
        },
      },
      include: {
        quotation: { include: { offer: true, dispatchLocation: true } },
      },
    });
    if (
      !quote ||
      quote.quotation.dispatchLocation.companyId !== scope.companyId ||
      quote.quotation.dispatchLocation.supplierId !==
        quote.quotation.offer.supplierId ||
      quote.remainingQuantity.gt(quote.confirmedQuantity) ||
      quote.quotation.unitPrice.lt(0) ||
      quote.quotation.unitPrice.decimalPlaces() > 2
    )
      throw new BadRequestException(
        'Valid approved quotation and supplier commitment required; price must fit order precision',
      );
    return quote;
  }

  private checkDeliveryDate(
    deliveryDate: Date | null | undefined,
    readyAt: Date,
  ) {
    // PurchaseOrder stores a date without a time. Use the end of that UTC date
    // as a lower-bound check, since no delivery schedule is available here.
    if (
      deliveryDate &&
      (!Number.isFinite(deliveryDate.getTime()) ||
        deliveryDate.getTime() + 86_400_000 <=
          Math.max(Date.now(), readyAt.getTime()))
    ) {
      throw new BadRequestException(
        'Expected delivery date is before supplier readiness or has already passed',
      );
    }
  }
  private checkQuoteQuantity(
    quantity: Prisma.Decimal,
    quote: Awaited<ReturnType<ProcurementService['availableQuote']>>,
  ) {
    if (
      quantity.lt(
        Prisma.Decimal.max(
          quote.quotation.minimumQuantity,
          quote.quotation.offer.minimumOrderQuantity,
        ),
      )
    )
      throw new BadRequestException('Quantity is below the supplier minimum');
  }

  private async checkOrderBalance(
    tx: Prisma.TransactionClient,
    requestItemId: string,
    requested: Prisma.Decimal,
    commitmentId: string,
    committed: Prisma.Decimal,
    added: Prisma.Decimal,
  ) {
    const requestOrders = await tx.purchaseOrderItem.aggregate({
      where: {
        purchaseRequestItemId: requestItemId,
        purchaseOrder: activeOrders,
      },
      _sum: { orderedQuantity: true },
    });
    const commitmentOrders = await tx.purchaseOrderItem.aggregate({
      where: {
        supplierCommitmentId: commitmentId,
        purchaseOrder: activeOrders,
      },
      _sum: { orderedQuantity: true },
    });
    if (
      (requestOrders._sum.orderedQuantity ?? zero).plus(added).gt(requested) ||
      (commitmentOrders._sum.orderedQuantity ?? zero).plus(added).gt(committed)
    )
      throw new ConflictException(
        'Order exceeds the remaining request or supplier commitment',
      );
  }

  private positive(value: string) {
    const decimal = new Prisma.Decimal(value);
    if (decimal.lte(0))
      throw new BadRequestException('Quantity must be positive');
    return decimal;
  }
}
