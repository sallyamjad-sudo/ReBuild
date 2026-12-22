import { ConflictException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PermissionScope } from '../auth/authorization.service.js';
import type {
  Prisma,
  StockAdjustmentRequest,
} from '../generated/prisma/client.js';
import {
  balanceJson,
  type Balances,
} from '../inventory/inventory-quantities.js';
import { submitApproval } from './approval-engine.js';

export const directAdjustmentPermissions = ['inventory.adjust'];
export const inspectionReviewPermissions = [
  'inventory_stock.read',
  'inventory.inspection.review',
];
export const reconciliationPermissions = [
  ...inspectionReviewPermissions,
  'inventory.adjust',
];

type Outcome = Pick<
  Prisma.ApprovalRequestGetPayload<object>,
  'id' | 'status' | 'executionStatus' | 'failureReason'
>;

export function approvalOutcome(request: Outcome) {
  return {
    outcome: 'APPROVAL_REQUEST' as const,
    approvalRequestId: request.id,
    status: request.status,
    executionStatus: request.executionStatus,
    failureReason: request.failureReason,
  };
}

export function assertFingerprint(previous: string | null, expected: string) {
  if (previous !== expected)
    throw new ConflictException(
      'This request key was used for a different operation',
    );
}

export async function previousAdjustment(
  tx: Prisma.TransactionClient,
  actor: string,
  key: string,
  fingerprint: string,
) {
  const previous = await tx.stockAdjustmentRequest.findUnique({
    where: {
      requestedById_requestKey: { requestedById: actor, requestKey: key },
    },
    include: { approvalRequest: true },
  });
  if (!previous) return null;
  assertFingerprint(previous.requestFingerprint, fingerprint);
  return approvalOutcome(previous.approvalRequest);
}

type AdjustmentInput = Pick<
  StockAdjustmentRequest,
  'kind' | 'reason' | 'requestKey' | 'requestFingerprint'
> &
  Partial<
    Pick<
      StockAdjustmentRequest,
      'inspectionId' | 'quantity' | 'condition' | 'subtract'
    >
  >;

export async function submitStockAdjustment(
  tx: Prisma.TransactionClient,
  actor: string,
  scope: PermissionScope,
  stock: Balances & { id: string; locationId: string; balanceRevision: bigint },
  target: Balances,
  details: AdjustmentInput,
  validate?: () => void,
) {
  const id = randomUUID();
  const originalBalances = balanceJson(stock);
  const targetBalances = balanceJson(target);
  const request = await submitApproval(
    tx,
    {
      id,
      type: 'STOCK_ADJUSTMENT',
      requesterId: actor,
      scopes: [scope],
    },
    {
      locationId: stock.locationId,
      inventoryStockId: stock.id,
      inspectionId: details.inspectionId,
      originalBalances,
      targetBalances,
      kind: details.kind,
      reason: details.reason,
      quantity: details.quantity,
      condition: details.condition,
      subtract: details.subtract,
    },
    validate,
  );
  if (!request) return null;
  await tx.stockAdjustmentRequest.create({
    data: {
      ...details,
      id,
      companyId: scope.companyId,
      requestedById: actor,
      approvalRequestId: request.id,
      inventoryStockId: stock.id,
      locationId: stock.locationId,
      expectedRevision: stock.balanceRevision,
      originalBalances,
      targetBalances,
    },
  });
  return approvalOutcome(request);
}

export function assertExpectedStock(
  operation: StockAdjustmentRequest,
  stock: Balances & { id: string; locationId: string; balanceRevision: bigint },
  scope: PermissionScope,
) {
  if (
    operation.companyId !== scope.companyId ||
    operation.locationId !== stock.locationId ||
    operation.inventoryStockId !== stock.id
  )
    throw new ConflictException(
      'The adjustment scope changed. Submit a new request.',
    );
  if (
    operation.expectedRevision !== stock.balanceRevision ||
    !matchesBalances(operation.originalBalances, stock)
  ) {
    throw new ConflictException(
      operation.kind === 'RECONCILIATION'
        ? 'Stock changed after submission. Record a new count before requesting reconciliation.'
        : 'Stock changed after submission. Submit a new request.',
    );
  }
}

export function matchesBalances(expected: Prisma.JsonValue, actual: Balances) {
  return (
    !!expected &&
    typeof expected === 'object' &&
    !Array.isArray(expected) &&
    Object.entries(balanceJson(actual)).every(
      ([name, amount]) => expected[name] === amount,
    )
  );
}
