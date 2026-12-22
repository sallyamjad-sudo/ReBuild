import {
  projectInventoryInconsistencies,
  projectPendingApprovals,
} from './project-closure-integrity.js';
import { ConflictException, Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';

const openRequests = ['DRAFT', 'SUBMITTED', 'PARTIALLY_FULFILLED'] as const;
const pendingTransfers = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'READY_TO_DISPATCH'] as const;

export type ClosureCheck = {
  id: string;
  title: string;
  status: 'CLEAR' | 'BLOCKED' | 'WARNING';
  severity: 'BLOCKER' | 'INFO';
  count: number | null;
  explanation: string;
  resolution: string;
};

function check(
  id: string,
  title: string,
  count: number,
  resolution: string,
): ClosureCheck {
  return {
    id,
    title,
    count,
    resolution,
    severity: 'BLOCKER',
    status: count ? 'BLOCKED' : 'CLEAR',
    explanation: count
      ? 'Unresolved records require settlement.'
      : 'No unresolved records found.',
  };
}

@Injectable()
export class ProjectClosureService {
  async evaluate(
    db: Prisma.TransactionClient,
    project: { id: string; companyId: string },
  ) {
    const projectId = project.id;
    const location: Prisma.InventoryLocationWhereInput = {
      companyId: project.companyId,
      OR: [
        { warehouseId: null, site: { projectId } },
        {
          siteId: null,
          warehouse: {
            projectId,
            companyId: project.companyId,
            warehouseType: 'PROJECT',
          },
        },
      ],
    };
    const dependencies = await this.locationChecks(db, location, { projectId });
    const [
      requests,
      allocations,
      demands,
      purchases,
      orders,
      approvals,
      inconsistencies,
    ] = await Promise.all([
      db.materialRequest.count({
        where: {
          projectId,
          companyId: project.companyId,
          status: { in: [...openRequests] },
        },
      }),
      db.projectAllocation.count({
        where: {
          quantity: { gt: 0 },
          OR: [{ projectId }, { inventoryStock: { location } }],
        },
      }),
      db.materialDemand.count({
        where: {
          projectId,
          companyId: project.companyId,
          status: { in: ['OPEN', 'PARTIALLY_FULFILLED'] },
        },
      }),
      db.purchaseRequest.count({
        where: {
          projectId,
          companyId: project.companyId,
          status: { in: ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'] },
        },
      }),
      db.purchaseOrder.count({
        where: {
          projectId,
          companyId: project.companyId,
          status: { in: ['DRAFT', 'ISSUED', 'PARTIALLY_RECEIVED'] },
        },
      }),
      projectPendingApprovals(db, projectId, project.companyId),
      projectInventoryInconsistencies(db, projectId, project.companyId),
    ]);
    const checks = [
      check(
        'inventoryIntegrity',
        'Inconsistent inventory relationships',
        inconsistencies,
        'Resolve inventory ownership, parent activity, or supplier relationships with an administrator.',
      ),
      check(
        'approvals',
        'Pending project approvals',
        approvals,
        'Resolve pending approvals in the owning workflows.',
      ),
      check(
        'requests',
        'Open material requests',
        requests,
        'Fulfill or cancel open requests through an authorized workflow.',
      ),
      check(
        'allocations',
        'Outstanding project allocations',
        allocations,
        'Release unused allocations after clearing their reservations.',
      ),
      ...dependencies,
      check(
        'demands',
        'Open material demands',
        demands,
        'Reconcile the demand records with the planning team.',
      ),
      check(
        'purchaseRequests',
        'Open purchase requests',
        purchases,
        'Resolve outstanding purchasing decisions.',
      ),
      check(
        'purchaseOrders',
        'Outstanding purchase orders',
        orders,
        'Confirm remaining receipts or cancel outstanding orders.',
      ),
      {
        id: 'externalObligations',
        title: 'Obligations outside ReBuild',
        count: null,
        status: 'WARNING',
        severity: 'INFO',
        explanation: 'Only records persisted in ReBuild can be evaluated.',
        resolution:
          'Confirm any outstanding obligations managed outside ReBuild.',
      } satisfies ClosureCheck,
    ];
    return { ready: checks.every((item) => item.status !== 'BLOCKED'), checks };
  }

  async locationChecks(
    db: Prisma.TransactionClient,
    location: Prisma.InventoryLocationWhereInput,
    related?: { projectId?: string; siteId?: string },
  ): Promise<ClosureCheck[]> {
    const stock = { location };
    const reservation: Prisma.ReservationWhereInput = {
      OR: [
        { inventoryStock: stock },
        ...(related ? [{ requestItem: { request: related } }] : []),
        ...(related?.projectId
          ? [{ projectAllocation: { projectId: related.projectId } }]
          : []),
      ],
    };
    const transfer: Prisma.TransferWhereInput = {
      OR: [
        { sourceLocation: location },
        { destinationLocation: location },
        ...(related ? [{ transferItems: { some: { reservation } } }] : []),
      ],
    };
    const [
      reservations,
      pending,
      inTransit,
      partial,
      usable,
      quarantined,
      damaged,
      reports,
      recoveries,
      waste,
      inspections,
    ] = await Promise.all([
      db.reservation.count({ where: { ...reservation, status: 'ACTIVE' } }),
      db.transfer.count({
        where: { ...transfer, status: { in: [...pendingTransfers] } },
      }),
      db.transfer.count({ where: { ...transfer, status: { in: ['IN_TRANSIT', 'ARRIVED'] } } }),
      db.transfer.count({ where: { ...transfer, status: 'PARTIALLY_RECEIVED' } }),
      db.inventoryStock.count({
        where: { ...stock, usableQuantity: { gt: 0 } },
      }),
      db.inventoryStock.count({
        where: { ...stock, quarantinedQuantity: { gt: 0 } },
      }),
      db.inventoryStock.count({
        where: { ...stock, damagedQuantity: { gt: 0 } },
      }),
      db.damageReport.count({
        where: {
          inventoryStock: stock,
          status: { in: ['REPORTED', 'UNDER_INSPECTION', 'ASSESSED'] },
        },
      }),
      db.materialRecovery.count({
        where: {
          inventoryStock: stock,
          status: { in: ['PROPOSED', 'APPROVED', 'PROCESSING', 'VERIFIED'] },
        },
      }),
      db.wasteRecord.count({
        where: {
          inventoryStock: stock,
          status: { in: ['PLANNED', 'PENDING_APPROVAL', 'APPROVED'] },
        },
      }),
      db.inventoryInspection.count({
        where: {
          inventoryStock: stock,
          status: { in: ['PENDING', 'REQUIRES_REVIEW'] },
        },
      }),
    ] as const);
    return [
      check(
        'inspections',
        'Unresolved inventory inspections',
        inspections,
        'Complete inspections or review the recorded discrepancies.',
      ),
      check(
        'reservations',
        'Active reservations',
        reservations,
        'Settle or release outstanding reservations.',
      ),
      check(
        'pendingTransfers',
        'Pending transfers',
        pending,
        'Complete or cancel pending transfers.',
      ),
      check(
        'inTransit',
        'Transfers in transit',
        inTransit,
        'Confirm receipt or settle the remaining in-transit material.',
      ),
      check(
        'partialTransfers',
        'Partially received transfers',
        partial,
        'Reconcile the outstanding shipment quantities.',
      ),
      check(
        'usableStock',
        'Usable stock rows',
        usable,
        'Move or reconcile remaining physical stock.',
      ),
      check(
        'quarantinedStock',
        'Quarantined stock rows',
        quarantined,
        'Inspect and settle quarantined stock.',
      ),
      check(
        'damagedStock',
        'Damaged stock rows',
        damaged,
        'Recover or dispose of damaged stock through an authorized workflow.',
      ),
      check(
        'damageReports',
        'Unresolved damage reports',
        reports,
        'Resolve outstanding damage assessments.',
      ),
      check(
        'recoveries',
        'Pending recoveries',
        recoveries,
        'Complete or cancel pending recovery operations.',
      ),
      check(
        'waste',
        'Pending waste operations',
        waste,
        'Complete or cancel pending waste handling.',
      ),
    ];
  }

  async assertLocationCanDeactivate(
    db: Prisma.TransactionClient,
    scope: { siteId: string } | { warehouseId: string } | { id: string },
  ) {
    const where: Prisma.InventoryLocationWhereInput = scope;
    const [checks, allocations, requests, demands] = await Promise.all([
      this.locationChecks(
        db,
        where,
        'siteId' in scope ? { siteId: scope.siteId } : undefined,
      ),
      db.projectAllocation.count({
        where: { inventoryStock: { location: where }, quantity: { gt: 0 } },
      }),
      'siteId' in scope
        ? db.materialRequest.count({
            where: { siteId: scope.siteId, status: { in: [...openRequests] } },
          })
        : 0,
      'siteId' in scope
        ? db.materialDemand.count({
            where: {
              siteId: scope.siteId,
              status: { in: ['OPEN', 'PARTIALLY_FULFILLED'] },
            },
          })
        : 0,
    ]);
    if (
      allocations ||
      requests ||
      demands ||
      checks.some((item) => item.status === 'BLOCKED')
    ) {
      throw new ConflictException(
        'Settle outstanding stock and operational obligations before deactivation',
      );
    }
  }
}
