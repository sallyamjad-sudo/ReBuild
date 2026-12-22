import { Injectable } from '@nestjs/common';
import { AuthorizationService } from '../auth/authorization.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { inventoryLocationScope } from '../inventory-locations/inventory-location-scope.js';
import {
  availability,
  commitments,
  sum,
} from '../inventory/inventory-quantities.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  calendarDate,
  choice,
  dateRange,
  fields,
  pagination,
  uuid,
} from '../projects/project-input.js';
import { readCursor } from './traceability-history.service.js';
import {
  allows,
  codeInclude,
  codesWhere,
  codeView,
  describePlace,
  person,
  placeInclude,
  stockInclude,
  stockWhere,
  subject,
  target,
  tracePermissions as p,
  type Grant,
  type Place,
} from './traceability-policy.js';
import { timeline, timelineCategories } from './traceability-timeline.js';

const domainPermissions = [
  'supplier-intelligence.read',
  'stock_movement.read',
  'inventory.inspection.read',
  'reservation.read',
  'material_requests.read',
  'approval.request.read',
  'damage.read',
  'damage.evidence',
  'transfer.receive',
];

@Injectable()
export class TraceabilityPassportService {
  constructor(
    private readonly db: PrismaService,
    private readonly auth: AuthorizationService,
  ) {}

  async read(actor: string, kind: string, id: string, raw: unknown) {
    const selected = subject(kind, id);
    const query = fields(raw, [
      'from',
      'to',
      'pageSize',
      'category',
      'cursor',
      'locationId',
    ]);
    const { pageSize } = pagination(query);
    const from =
      query.from === undefined ? undefined : calendarDate(query.from, 'from');
    const to =
      query.to === undefined ? undefined : calendarDate(query.to, 'to');
    dateRange(from, to);
    if (to) to.setUTCDate(to.getUTCDate() + 1);
    const category =
      query.category === undefined
        ? undefined
        : choice(query.category, 'event category', timelineCategories);
    const cursor = readCursor(query.cursor);
    const locationId =
      query.locationId === undefined
        ? undefined
        : uuid(query.locationId, 'location');
    return this.db.$transaction(
      async (tx) => {
        const grants = await this.auth.grants(
          actor,
          [...Object.values(p), ...domainPermissions],
          tx,
        );
        const anchor = await target(tx, grants, selected, [p.read, p.passport]);
        const companyId = anchor.scope.companyId;
        const batch = anchor.batch;
        const historyScope = await this.locations(
          tx,
          grants,
          companyId,
          batch.id,
        );
        const locations = anchor.stock
          ? historyScope.filter((stock) => stock.id === anchor.stock?.id)
          : historyScope;
        const filter = (code: string, rows = locations) =>
          rows.filter((row) =>
            allows(grants, code, inventoryLocationScope(row.location)),
          );
        const batchPlace = { companyId };
        const byId = new Map<string, Place>(
          historyScope.map((row) => [row.locationId, row.location]),
        );
        const damageStocks = filter('damage.read');
        const reservationStockIds = filter('reservation.read').map(
          (row) => row.id,
        );
        const transferLocations = filter('reservation.read', historyScope).map(
          (row) => row.locationId,
        );
        const relevantLocations = locations.map((row) => row.locationId);
        const [identifiers, reservations, shipments, damage, specifications] = [
          await tx.traceabilityCode.findMany({
            where: {
              AND: [
                codesWhere(grants, p.read, p.passport),
                {
                  companyId,
                  OR: [
                    { materialBatchId: batch.id },
                    {
                      inventoryStockId: { in: locations.map((row) => row.id) },
                    },
                  ],
                },
              ],
            },
            include: codeInclude,
            orderBy: [{ generatedAt: 'desc' }, { id: 'desc' }],
            take: 60,
          }),
          await tx.reservation.findMany({
            where: { inventoryStockId: { in: reservationStockIds } },
            include: {
              requestItem: {
                include: {
                  request: { include: { project: { select: { name: true } } } },
                },
              },
              reservedBy: { select: person },
              matchConfirmation: { select: { matchResultId: true } },
              damageImpacts: {
                where: {
                  report: {
                    companyId,
                    inventoryStockId: { in: damageStocks.map((row) => row.id) },
                  },
                },
                select: {
                  quantity: true,
                  previousQuantity: true,
                  report: { select: { id: true, reportCode: true } },
                },
              },
            },
            orderBy: [{ reservedAt: 'desc' }, { id: 'desc' }],
            take: 30,
          }),
          await tx.transferItem.findMany({
            where: {
              batchId: batch.id,
              transfer: {
                companyId,
                sourceLocationId: { in: transferLocations },
                OR: [
                  { sourceLocationId: { in: relevantLocations } },
                  { destinationLocationId: { in: relevantLocations } },
                ],
              },
              reservation: {
                inventoryStock: stockWhere(
                  grants,
                  p.read,
                  p.passport,
                  'reservation.read',
                ),
              },
            },
            include: {
              transfer: {
                include: {
                  sourceLocation: { include: placeInclude },
                  destinationLocation: { include: placeInclude },
                  requestedBy: { select: person },
                  logistics: {
                    select: {
                      driver: { select: person },
                      approvalRequestId: true,
                    },
                  },
                },
              },
              reservation: { select: { requestItemId: true } },
            },
            orderBy: [{ transfer: { requestedAt: 'desc' } }, { id: 'desc' }],
          }),
          await this.damage(
            tx,
            companyId,
            damageStocks.map((row) => row.id),
            filter('damage.evidence', damageStocks).map((row) => row.id),
          ),
          await tx.materialAttributeValue.findMany({
            where: { materialId: batch.materialId },
            select: {
              value: true,
              attribute: { select: { name: true, unit: true } },
            },
            orderBy: { attribute: { name: 'asc' } },
          }),
        ];
        const visibleShipments = shipments.filter(({ transfer }) => {
          const other = inventoryLocationScope(transfer.destinationLocation);
          return (
            other.companyId === companyId &&
            [p.read, p.passport, 'reservation.read'].every((code) =>
              allows(grants, code, other),
            )
          );
        });
        for (const { transfer } of visibleShipments) {
          byId.set(transfer.sourceLocationId, transfer.sourceLocation);
          byId.set(
            transfer.destinationLocationId,
            transfer.destinationLocation,
          );
        }
        const transferApprovals = visibleShipments.flatMap(({ transfer }) => {
          const id = transfer.logistics?.approvalRequestId;
          return id &&
            [transfer.sourceLocation, transfer.destinationLocation].every(
              (location) =>
                allows(
                  grants,
                  'approval.request.read',
                  inventoryLocationScope(location),
                ),
            )
            ? [id]
            : [];
        });
        const damageApprovalLocations = new Set(
          filter('approval.request.read', damageStocks).map((row) => row.id),
        );
        const wasteApprovals = damage.flatMap((report) =>
          damageApprovalLocations.has(report.inventoryStockId)
            ? report.damageAssessments.flatMap((assessment) =>
                assessment.wasteRecords.flatMap((row) =>
                  row.approvalRequestId ? [row.approvalRequestId] : [],
                ),
              )
            : [],
        );
        const stockApprovals = await tx.stockAdjustmentRequest.findMany({
          where: {
            inventoryStockId: {
              in: filter('approval.request.read').map((row) => row.id),
            },
          },
          select: { approvalRequestId: true },
        });
        const approvalIds = [
          ...new Set([
            ...transferApprovals,
            ...wasteApprovals,
            ...stockApprovals.flatMap((row) =>
              row.approvalRequestId ? [row.approvalRequestId] : [],
            ),
          ]),
        ];
        const approvals = await tx.approvalRequest.findMany({
          where: { id: { in: approvalIds }, workflow: { companyId } },
          select: {
            id: true,
            requestedAt: true,
            completedAt: true,
            status: true,
            operationType: true,
            executionStatus: true,
            workflow: { select: { name: true } },
          },
          orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
          take: 30,
        });
        const allCodeIds = await tx.traceabilityCode.findMany({
          where: {
            AND: [
              codesWhere(grants, p.read, p.passport),
              {
                companyId,
                OR: [
                  { materialBatchId: batch.id },
                  { inventoryStockId: { in: locations.map((row) => row.id) } },
                ],
              },
            ],
          },
          select: { id: true },
        });
        const codeIds = allCodeIds.map((row) => row.id);
        const history = await timeline(
          tx,
          {
            batch,
            kind: selected.kind,
            subjectId: selected.id,
            stockIds: locations.map((row) => row.id),
            companyId,
            movementLocations: filter('stock_movement.read').map(
              (row) => row.locationId,
            ),
            damageStockIds: damageStocks.map((row) => row.id),
            damageLocations: damageStocks.map((row) => row.locationId),
            inspectStockIds: filter('inventory.inspection.read').map(
              (row) => row.id,
            ),
            reservationStockIds,
            transfers: visibleShipments.map((row) => row.transferId),
            approvalIds,
            codes: codeIds,
            historyCodeIds: codeIds,
            historyLocations: filter(p.history, historyScope).map(
              (row) => row.locationId,
            ),
            companyHistory: allows(grants, p.history, batchPlace),
          },
          { from, to, category, pageSize, cursor, locationId },
        );
        const actors = await tx.user.findMany({
          where: {
            id: {
              in: history.items.flatMap((row) =>
                row.actorId ? [row.actorId] : [],
              ),
            },
          },
          select: { id: true, ...person },
        });
        const names = new Map(
          actors.map((row) => [
            row.id,
            { firstName: row.firstName, lastName: row.lastName },
          ]),
        );
        const stockRows = locations.map((row) => {
          const balance = availability(row);
          const scope = inventoryLocationScope(row.location);
          return {
            id: row.id,
            location: describePlace(row.location),
            physical: balance.physicalQuantity,
            usable: balance.usableQuantity,
            quarantined: balance.quarantinedQuantity,
            damaged: balance.damagedQuantity,
            reserved: balance.reservedQuantity,
            available: balance.freeQuantity,
            issues: balance.issues,
            inventoryHref: allows(grants, 'inventory_stock.read', scope)
              ? '/inventory?tab=stock&stockId=' + row.id
              : null,
          };
        });
        return {
          kind: selected.kind,
          id: selected.id,
          batch: {
            id: batch.id,
            code: batch.batchCode,
            supplier: batch.ownerCompanyId && allows(grants, 'supplier-intelligence.read', { companyId: batch.ownerCompanyId })
              ? batch.supplier?.name ?? null : null,
            receivedAt: batch.receivedAt,
            manufacturedAt: batch.manufacturedAt,
            expiresAt: batch.expiresAt,
            createdAt: batch.createdAt,
            isActive: batch.isActive,
          },
          material: batch.material,
          specifications,
          stocks: stockRows,
          totals: {
            physical: sum(stockRows.map((row) => row.physical)),
            usable: sum(stockRows.map((row) => row.usable)),
            quarantined: sum(stockRows.map((row) => row.quarantined)),
            damaged: sum(stockRows.map((row) => row.damaged)),
            reserved: sum(stockRows.map((row) => row.reserved)),
            available: sum(stockRows.map((row) => row.available)),
          },
          identifiers: identifiers.map(codeView),
          canPrint: grants.some((grant) => grant.code === p.print),
          reservations: reservations.map((row) => {
            const request = row.requestItem.request;
            const canReadRequest =
              request.companyId === companyId &&
              allows(grants, 'material_requests.read', {
                companyId,
                projectId: request.projectId,
                siteId: request.siteId,
              });
            return {
              id: row.id,
              status: row.status,
              quantity: row.quantity,
              actor: row.reservedBy,
              reservedAt: row.reservedAt,
              releasedAt: row.releasedAt,
              location: byId.get(
                locations.find((stock) => stock.id === row.inventoryStockId)
                  ?.locationId ?? '',
              )?.site?.name,
              damageImpacts: row.damageImpacts,
              request: canReadRequest
                ? {
                    project: request.project.name,
                    href:
                      '/material-matching?request=' +
                      request.id +
                      '&item=' +
                      row.requestItemId,
                    matchResultId: row.matchConfirmation?.matchResultId,
                  }
                : null,
            };
          }),
          shipments: visibleShipments.slice(0, 30).map((row) => ({
            id: row.transferId,
            planned: row.plannedQuantity,
            dispatched: row.dispatchedQuantity,
            usableReceived: row.receivedQuantity,
            damagedReceived: row.receivedDamagedQuantity,
            quarantinedReceived: row.receivedQuarantinedQuantity,
            inTransit: row.dispatchedQuantity
              .minus(row.receivedQuantity)
              .minus(row.receivedDamagedQuantity)
              .minus(row.receivedQuarantinedQuantity),
            source: describePlace(row.transfer.sourceLocation),
            destination: describePlace(row.transfer.destinationLocation),
            status: row.transfer.status,
            requestedAt: row.transfer.requestedAt,
            dispatchedAt: row.transfer.dispatchedAt,
            completedAt: row.transfer.completedAt,
            requestedBy: row.transfer.requestedBy,
            assignedDriver: row.transfer.logistics?.driver ?? null,
            href:
              '/transfer-logistics/' +
              row.reservation.requestItemId +
              '?shipment=' +
              row.transferId,
          })),
          damage: damage.map((report) => ({
            ...report,
            damageAssessments: report.damageAssessments.map((assessment) => ({
              ...assessment,
              wasteRecords: assessment.wasteRecords.map(
                ({ approvalRequestId, ...row }) => ({
                  ...row,
                  approvalRequestId:
                    approvalRequestId && approvalIds.includes(approvalRequestId)
                      ? approvalRequestId
                      : null,
                }),
              ),
            })),
          })),
          approvals,
          timeline: {
            next: history.next,
            items: history.items.map(
              ({ actorId, locationId, destinationId, ...row }) => ({
                ...row,
                actor: actorId ? (names.get(actorId) ?? null) : null,
                location:
                  locationId && byId.has(locationId)
                    ? describePlace(byId.get(locationId)!)
                    : null,
                destination:
                  destinationId && byId.has(destinationId)
                    ? describePlace(byId.get(destinationId)!)
                    : null,
              }),
            ),
          },
        };
      },
      { isolationLevel: 'RepeatableRead', timeout: 15000 },
    );
  }

  private locations(
    tx: Prisma.TransactionClient,
    grants: Grant[],
    companyId: string,
    batchId: string,
  ) {
    return tx.inventoryStock.findMany({
      where: {
        batchId,
        AND: [
          stockWhere(grants, p.read, p.passport),
          { location: { companyId } },
        ],
      },
      include: { ...stockInclude, ...commitments },
      orderBy: { locationId: 'asc' },
    });
  }

  private async damage(
    tx: Prisma.TransactionClient,
    companyId: string,
    ids: string[],
    evidenceIds: string[],
  ) {
    const reports = await tx.damageReport.findMany({
      where: { companyId, inventoryStockId: { in: ids } },
      select: {
        id: true,
        reportCode: true,
        inventoryStockId: true,
        reason: true,
        status: true,
        reportedQuantity: true,
        reportedAt: true,
        heldQuantity: true,
        damageAssessments: {
          select: {
            id: true,
            assessedQuantity: true,
            condition: true,
            restrictions: true,
            alternativeApplication: true,
            recommendations: true,
            materialRecoverys: {
              select: {
                id: true,
                recoveryType: true,
                quantity: true,
                status: true,
                verifiedQuantity: true,
                completedAt: true,
                intendedApplication: true,
              },
            },
            wasteRecords: {
              select: {
                id: true,
                wasteType: true,
                quantity: true,
                status: true,
                completedAt: true,
                approvalRequestId: true,
              },
            },
          },
        },
      },
      orderBy: [{ reportedAt: 'desc' }, { id: 'desc' }],
      take: 30,
    });
    const evidence = await tx.damageEvidence.findMany({
      where: {
        report: {
          id: { in: reports.map((row) => row.id) },
          companyId,
          inventoryStockId: { in: evidenceIds },
        },
      },
      select: {
        id: true,
        reportId: true,
        stage: true,
        filename: true,
        description: true,
        uploadedAt: true,
        uploadedBy: { select: person },
      },
      orderBy: [{ uploadedAt: 'desc' }, { id: 'desc' }],
    });
    const byReport = new Map<string, typeof evidence>();
    for (const row of evidence) {
      const photos = byReport.get(row.reportId) ?? [];
      photos.push(row);
      byReport.set(row.reportId, photos);
    }
    return reports.map((report) => ({
      ...report,
      evidence: byReport.get(report.id) ?? [],
    }));
  }
}
