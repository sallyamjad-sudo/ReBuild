import type { Prisma } from '../generated/prisma/client.js';
import { sum } from '../inventory/inventory-quantities.js';
import { compareHistory, readCursor } from './traceability-history.service.js';

type Category =
  | 'identity'
  | 'inventory'
  | 'transfer'
  | 'custody'
  | 'damage'
  | 'reservations'
  | 'approvals'
  | 'scans';
export const timelineCategories = [
  'identity',
  'inventory',
  'transfer',
  'custody',
  'damage',
  'reservations',
  'approvals',
  'scans',
] as const;
type Item = {
  id: string;
  at: Date;
  type: string;
  category: Category;
  actorId?: string | null;
  locationId?: string | null;
  destinationId?: string | null;
  quantity?: Prisma.Decimal | null;
  notes?: string | null;
  href?: string;
  custody?: boolean;
};
type Selection = {
  batch: { id: string; createdAt: Date };
  kind: 'BATCH' | 'STOCK';
  subjectId: string;
  stockIds: string[];
  companyId: string;
  movementLocations: string[];
  damageStockIds: string[];
  damageLocations: string[];
  inspectStockIds: string[];
  reservationStockIds: string[];
  transfers: string[];
  approvalIds: string[];
  codes: string[];
  historyCodeIds: string[];
  historyLocations: string[];
  companyHistory: boolean;
};
type Bounds = {
  from?: Date;
  to?: Date;
  cursor?: ReturnType<typeof readCursor>;
  pageSize: number;
  category?: Category;
  locationId?: string;
};
type Source<F extends string> = {
  AND: (
    | Partial<Record<F, { gte?: Date; lt?: Date; lte?: Date } | Date>>
    | {
        OR: (Partial<Record<F, { lt: Date } | Date>> & {
          id?: { lt: string };
        })[];
      }
  )[];
};
function period<F extends string>(
  field: F,
  prefix: string,
  b: Bounds,
): Source<F> {
  const range = {
    [field]: { gte: b.from, lt: b.to },
  } as Source<F>['AND'][number];
  if (!b.cursor) return { AND: [range] };
  const point = b.cursor;
  const [stream, id] = point.id.split(':');
  const earlier = { [field]: { lt: point.date } } as Partial<
    Record<F, { lt: Date }>
  >;
  const same = { [field]: point.date } as Partial<Record<F, Date>>;
  if (prefix < stream) return { AND: [range, { OR: [earlier, same] }] };
  if (prefix === stream && id)
    return { AND: [range, { OR: [earlier, { ...same, id: { lt: id } }] }] };
  return { AND: [range, earlier] };
}
const order = <F extends string>(field: F) =>
  [{ [field]: 'desc' }, { id: 'desc' }] as (
    Record<F, 'desc'> | { id: 'desc' }
  )[];
const codeLink = (id: string) => '/traceability?identifier=' + id;

export async function timeline(
  tx: Prisma.TransactionClient,
  scope: Selection,
  options: Bounds,
) {
  const { category, pageSize, locationId } = options;
  const take = pageSize + 1;
  const include = (value: Category) => !category || category === value;
  const add = (prefix: string, id: string, item: Omit<Item, 'id'>): Item => ({
    id: prefix + ':' + id,
    ...item,
  });
  const events: Item[] = [];
  const inLocation = (ids: string[]) => ({
    in: locationId ? ids.filter((id) => id === locationId) : ids,
  });

  if (include('identity')) {
    if (scope.kind === 'BATCH' && !locationId)
      events.push(
        add('B', scope.batch.id, {
          at: scope.batch.createdAt,
          type: 'BATCH_REGISTERED',
          category: 'identity',
        }),
      );
    const issued = await tx.traceabilityCode.findMany({
      where: {
        id: { in: scope.codes },
        ...period('generatedAt', 'C', options),
        inventoryStock: locationId ? { locationId } : undefined,
      },
      orderBy: order('generatedAt'),
      take,
    });
    const revoked = await tx.traceabilityCode.findMany({
      where: {
        id: { in: scope.codes },
        revokedAt: { not: null },
        ...period('revokedAt', 'V', options),
        inventoryStock: locationId ? { locationId } : undefined,
      },
      orderBy: order('revokedAt'),
      take,
    });
    for (const row of issued)
      events.push(
        add('C', row.id, {
          at: row.generatedAt,
          category: 'identity',
          type: row.replacesId ? 'IDENTIFIER_REPLACED' : 'IDENTIFIER_ISSUED',
          actorId: row.issuedById,
          href: codeLink(row.id),
        }),
      );
    for (const row of revoked)
      if (row.revokedAt)
        events.push(
          add('V', row.id, {
            at: row.revokedAt,
            category: 'identity',
            type: 'IDENTIFIER_REVOKED',
            actorId: row.revokedById,
            notes: row.revokeReason,
            href: codeLink(row.id),
          }),
        );
  }

  if (include('inventory') || category === 'custody') {
    const physical = ['RECEIPT', 'ISSUE', 'TRANSFER', 'DISPOSAL'] as const;
    const movements = await tx.stockMovement.findMany({
      where: {
        batchId: scope.batch.id,
        movementType:
          category === 'custody' ? { in: [...physical] } : undefined,
        ...period('createdAt', 'M', options),
        OR: [
          {
            sourceLocationId: inLocation(scope.movementLocations),
            OR: [
              { destinationLocationId: null },
              { destinationLocationId: { in: scope.movementLocations } },
            ],
          },
          {
            destinationLocationId: inLocation(scope.movementLocations),
            OR: [
              { sourceLocationId: null },
              { sourceLocationId: { in: scope.movementLocations } },
            ],
          },
        ],
        NOT: [
          { movementType: 'TRANSFER', referenceId: { in: scope.transfers } },
          ...(category === 'inventory'
            ? []
            : [
                {
                  reason: {
                    in: [
                      'Damage condition change',
                      'Confirmed damage waste removal',
                    ],
                  },
                  OR: [
                    { sourceLocationId: { in: scope.damageLocations } },
                    { destinationLocationId: { in: scope.damageLocations } },
                  ],
                },
              ]),
        ],
      },
      orderBy: order('createdAt'),
      take,
    });
    for (const row of movements)
      events.push(
        add('M', row.id, {
          at: row.createdAt,
          type: 'STOCK_' + row.movementType,
          category: 'inventory',
          actorId: row.performedById,
          locationId: row.sourceLocationId,
          destinationId: row.destinationLocationId,
          quantity: row.quantity,
          notes: row.condition,
          custody: physical.some((type) => type === row.movementType),
        }),
      );
    if (include('inventory')) {
      const inspections = await tx.inventoryInspection.findMany({
        where: {
          inventoryStockId: { in: scope.inspectStockIds },
          ...period('inspectedAt', 'I', options),
          inventoryStock: locationId ? { locationId } : undefined,
        },
        include: { inventoryStock: { select: { locationId: true } } },
        orderBy: order('inspectedAt'),
        take,
      });
      for (const row of inspections)
        events.push(
          add('I', row.id, {
            at: row.inspectedAt,
            type: 'INVENTORY_INSPECTION',
            category: 'inventory',
            actorId: row.inspectedById,
            locationId: row.inventoryStock.locationId,
            quantity: row.observedQuantity,
            notes: row.conditionNotes,
          }),
        );
    }
  }

  if (include('transfer') || category === 'custody') {
    const transferScope = {
      id: { in: scope.transfers },
      OR: locationId
        ? [
            { sourceLocationId: locationId },
            { destinationLocationId: locationId },
          ]
        : undefined,
    };
    const logistics = await tx.transferLogisticsEvent.findMany({
      where: {
        logistics: { transfer: transferScope },
        ...period('occurredAt', 'T', options),
        type:
          category === 'custody'
            ? 'DISPATCHED'
            : {
                notIn: [
                  'LIVE_LOCATION',
                  'MANUAL_LOCATION',
                  'PARTIAL_RECEIPT',
                  'COMPLETED',
                  'APPROVAL_REQUESTED',
                  'APPROVED',
                  'REJECTED',
                ],
              },
      },
      include: {
        logistics: {
          include: {
            transfer: {
              include: {
                transferItems: {
                  select: {
                    dispatchedQuantity: true,
                    plannedQuantity: true,
                    reservation: { select: { requestItemId: true } },
                  },
                },
              },
            },
          },
        },
      },
      orderBy: order('occurredAt'),
      take,
    });
    for (const row of logistics) {
      const transfer = row.logistics.transfer;
      const item = transfer.transferItems[0];
      events.push(
        add('T', row.id, {
          at: row.occurredAt,
          type: 'TRANSFER_' + row.type,
          category: 'transfer',
          actorId: row.actorUserId,
          locationId: transfer.sourceLocationId,
          destinationId: transfer.destinationLocationId,
          quantity:
            row.type === 'DISPATCHED' ? item?.dispatchedQuantity : undefined,
          custody: row.type === 'DISPATCHED',
          href:
            item &&
            '/transfer-logistics/' +
              item.reservation.requestItemId +
              '?shipment=' +
              transfer.id,
        }),
      );
    }
    const receipts = await tx.transferReceipt.findMany({
      where: {
        logistics: { transfer: transferScope },
        ...period('receivedAt', 'P', options),
      },
      include: { logistics: { include: { transfer: true } } },
      orderBy: order('receivedAt'),
      take,
    });
    for (const row of receipts) {
      const transfer = row.logistics.transfer;
      events.push(
        add('P', row.id, {
          at: row.receivedAt,
          type: 'TRANSFER_RECEIPT',
          category: 'transfer',
          actorId: row.actorUserId,
          locationId: transfer.sourceLocationId,
          destinationId: transfer.destinationLocationId,
          quantity: sum([
            row.usableQuantity,
            row.damagedQuantity,
            row.quarantinedQuantity,
          ]),
          custody: true,
        }),
      );
    }
  }

  if (include('damage') || category === 'custody') {
    const rows = await tx.damageEvent.findMany({
      where: {
        report: {
          companyId: scope.companyId,
          inventoryStockId: { in: scope.damageStockIds },
          inventoryStock: locationId ? { locationId } : undefined,
        },
        type:
          category === 'custody'
            ? {
                in: [
                  'ASSESSED_PORTION',
                  'RECOVERY_VERIFIED',
                  'WASTE_COMPLETED',
                ],
              }
            : undefined,
        ...period('occurredAt', 'D', options),
      },
      include: {
        report: {
          select: { inventoryStock: { select: { locationId: true } } },
        },
      },
      orderBy: order('occurredAt'),
      take,
    });
    for (const row of rows)
      events.push(
        add('D', row.id, {
          at: row.occurredAt,
          type: row.type,
          category: 'damage',
          actorId: row.actorId,
          quantity: row.quantity,
          locationId: row.report.inventoryStock.locationId,
          href: '/damage-waste/' + row.reportId,
          custody: [
            'ASSESSED_PORTION',
            'RECOVERY_VERIFIED',
            'WASTE_COMPLETED',
          ].includes(row.type),
        }),
      );
  }

  if (include('reservations')) {
    const base = {
      inventoryStockId: { in: scope.reservationStockIds },
      inventoryStock: locationId ? { locationId } : undefined,
    };
    const holds = await tx.reservation.findMany({
      where: { ...base, ...period('reservedAt', 'H', options) },
      include: { inventoryStock: { select: { locationId: true } } },
      orderBy: order('reservedAt'),
      take,
    });
    const releases = await tx.reservation.findMany({
      where: {
        ...base,
        releasedAt: { not: null },
        ...period('releasedAt', 'L', options),
      },
      include: { inventoryStock: { select: { locationId: true } } },
      orderBy: order('releasedAt'),
      take,
    });
    for (const row of holds)
      events.push(
        add('H', row.id, {
          at: row.reservedAt,
          type: 'RESERVATION_RECORDED',
          category: 'reservations',
          actorId: row.reservedById,
          locationId: row.inventoryStock.locationId,
        }),
      );
    for (const row of releases)
      if (row.releasedAt)
        events.push(
          add('L', row.id, {
            at: row.releasedAt,
            type: 'RESERVATION_CLOSED',
            category: 'reservations',
            locationId: row.inventoryStock.locationId,
            notes: row.status,
          }),
        );
  }

  if (include('approvals') && !locationId) {
    const [requests, decisions] = [
      await tx.approvalRequest.findMany({
        where: {
          id: { in: scope.approvalIds },
          ...period('requestedAt', 'A', options),
        },
        orderBy: order('requestedAt'),
        take,
      }),
      await tx.approvalDecision.findMany({
        where: {
          approvalRequestId: { in: scope.approvalIds },
          ...period('decidedAt', 'O', options),
        },
        orderBy: order('decidedAt'),
        take,
      }),
    ];
    for (const row of requests)
      events.push(
        add('A', row.id, {
          at: row.requestedAt,
          type: 'APPROVAL_REQUESTED',
          category: 'approvals',
          actorId: row.requestedById,
          href: '/approvals/requests/' + row.id,
        }),
      );
    for (const row of decisions)
      events.push(
        add('O', row.id, {
          at: row.decidedAt,
          type: 'APPROVAL_' + row.decision,
          category: 'approvals',
          actorId: row.decidedById,
          href: '/approvals/requests/' + row.approvalRequestId,
        }),
      );
  }

  if (include('scans')) {
    const rows = await tx.scanEvent.findMany({
      where: {
        traceabilityCodeId: { in: scope.historyCodeIds },
        ...period('scannedAt', 'S', options),
        OR: [
          { locationId: inLocation(scope.historyLocations) },
          ...(!locationId && scope.companyHistory
            ? [{ locationId: null }]
            : []),
        ],
      },
      orderBy: order('scannedAt'),
      take,
    });
    for (const row of rows)
      events.push(
        add('S', row.id, {
          at: row.scannedAt,
          type: 'SCAN_' + row.result,
          category: 'scans',
          actorId: row.scannedById,
          locationId: row.locationId,
          notes: row.reasonCode,
        }),
      );
  }

  const eligible = events
    .filter(
      (event) =>
        (!options.from || event.at >= options.from) &&
        (!options.to || event.at < options.to) &&
        (!options.cursor ||
          compareHistory(event, {
            at: options.cursor.date,
            id: options.cursor.id,
          }) > 0),
    )
    .sort(compareHistory);
  const items = eligible.slice(0, pageSize);
  const last = items.at(-1);
  return {
    items,
    next:
      eligible.length > pageSize && last
        ? last.at.toISOString() + '|' + last.id
        : null,
  };
}
