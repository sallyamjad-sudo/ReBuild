import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type {
  AuthorizationService,
  PermissionScope,
} from '../auth/authorization.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import {
  inventoryLocationScope,
  locationScopeRelations,
  stockLocationFilters,
} from '../inventory-locations/inventory-location-scope.js';
import { choice, uuid } from '../projects/project-input.js';

export const tracePermissions = {
  read: 'traceability.read',
  scan: 'traceability.scan',
  passport: 'traceability.passport',
  generate: 'traceability.generate',
  bulk: 'traceability.bulk',
  print: 'traceability.print',
  manage: 'traceability.manage',
  history: 'traceability.history',
  alerts: 'traceability.alerts',
} as const;

export const kinds = ['BATCH', 'STOCK'] as const;
export const codeTypes = ['QR', 'BARCODE'] as const;
export const scanTypes = [
  'LOOKUP',
  'RECEIPT',
  'DISPATCH',
  'TRANSFER',
  'INSPECTION',
  'INVENTORY_CHECK',
] as const;
export const scanSources = [
  'MANUAL',
  'CAMERA',
  'IMAGE',
  'LINK',
  'WEDGE',
] as const;
export type Kind = (typeof kinds)[number];
export type Grant = Awaited<ReturnType<AuthorizationService['grants']>>[number];
export type Subject = { kind: Kind; id: string };
export const person = { firstName: true, lastName: true } as const;

export const placeInclude = {
  site: {
    include: {
      project: {
        select: { id: true, companyId: true, name: true, status: true },
      },
    },
  },
  warehouse: {
    include: {
      project: {
        select: { id: true, companyId: true, name: true, status: true },
      },
    },
  },
} satisfies Prisma.InventoryLocationInclude;
export const materialDetails = {
  id: true,
  code: true,
  name: true,
  baseUnit: true,
  isActive: true,
  category: { select: { name: true, isActive: true } },
} satisfies Prisma.MaterialSelect;
const batchInclude = {
  material: { select: materialDetails },
  supplier: { select: { companyId: true, name: true } },
} satisfies Prisma.MaterialBatchInclude;
export const stockInclude = {
  batch: { include: batchInclude },
  location: { include: placeInclude },
} satisfies Prisma.InventoryStockInclude;
export const codeInclude = {
  materialBatch: { include: batchInclude },
  inventoryStock: { include: stockInclude },
  issuedBy: { select: person },
  revokedBy: { select: person },
} satisfies Prisma.TraceabilityCodeInclude;

export const encodeIdentifier = () =>
  'RB1' + randomBytes(16).toString('hex').toUpperCase();
export function parseIdentifier(raw: unknown) {
  if (typeof raw !== 'string' || raw.length > 100) return null;
  const value = raw.trim().toUpperCase();
  return /^RB1[A-F0-9]{32}$/.test(value) ? value : null;
}

export function subject(kind: unknown, id: unknown): Subject {
  return {
    kind: choice(kind, 'target type', kinds),
    id: uuid(id, 'target ID'),
  };
}

export const reference = ({ kind, id }: Subject) =>
  kind === 'BATCH'
    ? { materialBatchId: id, inventoryStockId: null }
    : { materialBatchId: null, inventoryStockId: id };

export function allows(grants: Grant[], code: string, scope: PermissionScope) {
  return grants.some(
    (grant) =>
      grant.code === code &&
      grant.companyId === scope.companyId &&
      (!grant.projectId || grant.projectId === scope.projectId) &&
      (!grant.siteId || grant.siteId === scope.siteId),
  );
}

export function locationWhere(
  grants: Grant[],
  ...codes: string[]
): Prisma.InventoryLocationWhereInput {
  const scopes = codes.map((code) =>
    stockLocationFilters(grants.filter((grant) => grant.code === code)),
  );
  return scopes.some((scope) => scope.length === 0)
    ? { id: { in: [] } }
    : { AND: scopes.map((OR) => ({ OR })) };
}

export function stockWhere(
  grants: Grant[],
  ...codes: string[]
): Prisma.InventoryStockWhereInput {
  const companies = [
    ...new Set(
      grants.filter((g) => codes.includes(g.code)).map((g) => g.companyId),
    ),
  ];
  return {
    OR: companies.map((companyId) => ({
      location: { companyId, ...locationWhere(grants, ...codes) },
      batch: {
        AND: [
          { OR: [{ ownerCompanyId: null }, { ownerCompanyId: companyId }] },
          { OR: [{ supplierId: null }, { supplier: { companyId } }] },
        ],
      },
    })),
  };
}

export function batchWhere(
  grants: Grant[],
  ...codes: string[]
): Prisma.MaterialBatchWhereInput {
  const companies = [
    ...new Set(
      grants.filter((g) => codes.includes(g.code)).map((g) => g.companyId),
    ),
  ];
  return {
    OR: companies.map((companyId) => ({
      ownerCompanyId: companyId,
      AND: [
        { OR: [{ supplierId: null }, { supplier: { companyId } }] },
        ...(codes.every((code) => allows(grants, code, { companyId }))
          ? []
          : [
              {
                inventoryStocks: {
                  some: {
                    location: { companyId, ...locationWhere(grants, ...codes) },
                  },
                },
              },
            ]),
      ],
    })),
  };
}

export function codesWhere(
  grants: Grant[],
  ...codes: string[]
): Prisma.TraceabilityCodeWhereInput {
  const companies = [
    ...new Set(
      grants.filter((g) => codes.includes(g.code)).map((g) => g.companyId),
    ),
  ];
  if (!companies.length) return { id: { in: [] } };
  return {
    OR: companies.flatMap((companyId) => {
      const scope = grants.filter((g) => g.companyId === companyId);
      return [
        {
          companyId,
          materialBatchId: null,
          inventoryStock: stockWhere(scope, ...codes),
        },
        {
          companyId,
          inventoryStockId: null,
          materialBatch: batchWhere(scope, ...codes),
        },
      ];
    }),
  };
}

export type Place = Prisma.InventoryLocationGetPayload<{
  include: typeof placeInclude;
}>;
export function describePlace(location: Place) {
  const entity = location.site ?? location.warehouse;
  return {
    id: location.id,
    name: entity?.name ?? 'Inventory location',
    projectId: entity?.project?.id,
    projectName: entity?.project?.name,
    siteId: location.siteId,
  };
}

export async function target(
  tx: Prisma.TransactionClient,
  grants: Grant[],
  input: Subject,
  codes: string[],
  mutate = false,
) {
  if (input.kind === 'STOCK') {
    const stock = await tx.inventoryStock.findFirst({
      where: { id: input.id, ...stockWhere(grants, ...codes) },
      include: stockInclude,
    });
    if (!stock) throw new NotFoundException('Traceability target not found');
    return {
      batch: stock.batch,
      stock,
      scope: inventoryLocationScope(stock.location),
    };
  }
  const batch = await tx.materialBatch.findFirst({
    where: { id: input.id, ...batchWhere(grants, ...codes) },
    include: batchInclude,
  });
  if (!batch?.ownerCompanyId)
    throw new NotFoundException('Traceability target not found');
  const scope: PermissionScope = { companyId: batch.ownerCompanyId };
  if (mutate && !codes.every((code) => allows(grants, code, scope)))
    throw new ForbiddenException(
      'Company-wide authority is required to manage a batch identifier',
    );
  return { batch, stock: null, scope };
}

export type IdentifiedCode = Prisma.TraceabilityCodeGetPayload<{
  include: typeof codeInclude;
}>;
export function codeView(row: IdentifiedCode) {
  const batch = row.materialBatch ?? row.inventoryStock?.batch;
  if (!batch) throw new ConflictException('Identifier has no verified target');
  return {
    id: row.id,
    companyId: row.companyId,
    value: row.codeValue,
    type: row.codeType,
    status: row.status,
    generatedAt: row.generatedAt,
    revokedAt: row.revokedAt,
    issuedBy: row.issuedBy,
    revokedBy: row.revokedBy,
    revokeReason: row.revokeReason,
    replacesId: row.replacesId,
    batchId: batch.id,
    batchCode: batch.batchCode,
    kind: row.materialBatch ? 'BATCH' : 'STOCK',
    targetId: row.materialBatchId ?? row.inventoryStockId,
    material: batch.material,
    location: row.inventoryStock
      ? describePlace(row.inventoryStock.location)
      : null,
  };
}

export async function codeById(
  tx: Prisma.TransactionClient,
  id: string,
  grants: Grant[],
  ...codes: string[]
) {
  const row = await tx.traceabilityCode.findFirst({
    where: { id, ...codesWhere(grants, ...codes) },
    include: codeInclude,
  });
  if (!row) throw new NotFoundException('Traceability identifier not found');
  return row;
}

export const approvedAt = (value: { location: Place }) =>
  inventoryLocationScope(value.location);
export { locationScopeRelations };
