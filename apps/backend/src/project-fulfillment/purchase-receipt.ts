import { ConflictException, NotFoundException } from '@nestjs/common';
import type { AuthorizationService } from '../auth/authorization.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import {
  quantity,
  sum,
  assertBalanceFits,
} from '../inventory/inventory-quantities.js';
import {
  inventoryLocationScope,
  locationScopeRelations,
} from '../inventory-locations/inventory-location-scope.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import {
  assertLocationAcceptsActivity,
  assertProjectOperations,
} from '../projects/project-policy.js';
import type { StockMovementsService } from '../stock-movements/stock-movements.service.js';
import type { PurchaseReceiptDto } from './project-fulfillment.dto.js';
import type { ProjectScope } from './project-workflow.service.js';

export async function receivePurchase(
  tx: Prisma.TransactionClient,
  auth: AuthorizationService,
  notifications: NotificationsService,
  movements: StockMovementsService,
  scope: ProjectScope,
  actor: string,
  id: string,
  input: PurchaseReceiptDto,
) {
  await auth.assertPermission(actor, 'procurement.receive', scope, tx);
  const order = await tx.purchaseOrder.findFirst({
    where: { id, ...scope, supplier: { companyId: scope.companyId } },
    include: {
      purchaseOrderItems: {
        include: {
          material: true,
          purchaseRequestItem: {
            include: { demand: true, purchaseRequest: true },
          },
        },
      },
    },
  });
  const location = await tx.inventoryLocation.findFirst({
    where: { id: input.locationId, companyId: scope.companyId },
    include: locationScopeRelations,
  });
  if (!order || !location)
    throw new NotFoundException('Order or destination unavailable');
  const destination = inventoryLocationScope(location);
  if (destination.projectId !== scope.projectId)
    throw new NotFoundException('Destination outside order project');
  await auth.assertPermissions(
    actor,
    ['inventory_stock.create', 'stock_movement.create'],
    destination,
    tx,
  );
  const amounts = {
    usable: quantity(input.usable, 'usable', true),
    damaged: quantity(input.damaged, 'damaged', true),
    quarantined: quantity(input.quarantined, 'quarantined', true),
  };
  const total = sum(Object.values(amounts));
  assertBalanceFits(total);
  const [line] = order.purchaseOrderItems;
  if (total.lte(0) || order.purchaseOrderItems.length !== 1)
    throw new ConflictException(
      'Expected one order line and a positive delivery',
    );
  // The client-generated UUID identifies one physical delivery across retries and actors.
  const previous = await tx.purchaseReceiptLine.findUnique({
    where: { id: input.requestKey },
  });
  if (previous) {
    if (
      previous.purchaseOrderId !== id ||
      previous.purchaseOrderItemId !== line.id ||
      previous.materialBatchId !== input.batchId ||
      previous.receivedById !== actor ||
      previous.destinationId !== location.id ||
      !previous.usableQuantity?.eq(amounts.usable) ||
      !previous.damagedQuantity?.eq(amounts.damaged) ||
      !previous.quarantinedQuantity?.eq(amounts.quarantined)
    )
      throw new ConflictException('Receipt key already used');
    return previous;
  }
  assertLocationAcceptsActivity(location);
  await assertProjectOperations(tx, [scope.projectId], 'settle');
  const requestLine = line.purchaseRequestItem;
  const demand = requestLine?.demand;
  const request = requestLine?.purchaseRequest;
  const receivedQuantity = line.receivedQuantity.plus(total);
  if (
    !order.issuedAt ||
    !['ISSUED', 'PARTIALLY_RECEIVED'].includes(order.status) ||
    receivedQuantity.gt(line.orderedQuantity) ||
    !request ||
    !demand ||
    request.companyId !== scope.companyId ||
    request.projectId !== scope.projectId ||
    !['APPROVED', 'ORDERED'].includes(request.status) ||
    demand.companyId !== scope.companyId ||
    demand.projectId !== scope.projectId ||
    (demand.siteId && demand.siteId !== destination.siteId) ||
    !['OPEN', 'PARTIALLY_FULFILLED'].includes(demand.status) ||
    line.materialId !== demand.materialId ||
    requestLine.materialId !== line.materialId ||
    line.material.baseUnit !== line.unit ||
    requestLine.unit !== line.unit
  )
    throw new ConflictException(
      'Order, destination or outstanding demand changed',
    );
  const fulfilledQuantity = demand.fulfilledQuantity.plus(amounts.usable);
  if (fulfilledQuantity.gt(demand.requiredQuantity))
    throw new ConflictException('Delivery exceeds outstanding demand');
  const batch = await tx.materialBatch.findFirst({
    where: {
      id: input.batchId,
      ownerCompanyId: scope.companyId,
      materialId: line.materialId,
      supplierId: order.supplierId,
      isActive: true,
    },
  });
  if (!batch) throw new NotFoundException('Matching supplier batch required');
  const receipt = await tx.purchaseReceiptLine.create({
    data: {
      id: input.requestKey,
      purchaseOrderId: id,
      purchaseOrderItemId: line.id,
      materialBatchId: batch.id,
      destinationId: location.id,
      receivedById: actor,
      receivedQuantity: total,
      usableQuantity: amounts.usable,
      damagedQuantity: amounts.damaged,
      quarantinedQuantity: amounts.quarantined,
    },
  });
  await movements.postPurchaseReceipt(
    tx,
    actor,
    receipt.id,
    batch.id,
    location.id,
    amounts,
  );
  await tx.purchaseOrderItem.update({
    where: { id: line.id },
    data: { receivedQuantity },
  });
  await tx.purchaseOrder.update({
    where: { id },
    data: {
      status: receivedQuantity.eq(line.orderedQuantity)
        ? 'RECEIVED'
        : 'PARTIALLY_RECEIVED',
    },
  });
  if (amounts.usable.gt(0))
    await tx.materialDemand.update({
      where: { id: demand.id },
      data: {
        fulfilledQuantity,
        status: fulfilledQuantity.eq(demand.requiredQuantity)
          ? 'FULFILLED'
          : 'PARTIALLY_FULFILLED',
      },
    });
  await tx.auditLog.create({
    data: {
      companyId: scope.companyId,
      actorUserId: actor,
      entityType: 'PurchaseReceiptLine',
      entityId: receipt.id,
      action: 'procurement.received',
      newValues: { orderId: id, quantity: total.toString() },
      occurredAt: new Date(),
    },
  });
  await notifications.enqueue(tx, {
    companyId: scope.companyId,
    eventType: 'PURCHASE_RECEIVED',
    eventKey: 'purchase-receipt:' + receipt.id,
    resourceType: 'PROCUREMENT',
    resourceId: id,
    recipientIds: await notifications.recipients(
      tx,
      [scope],
      ['procurement.read'],
    ),
  });
  return receipt;
}
