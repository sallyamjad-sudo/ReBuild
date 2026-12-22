import { ConflictException } from '@nestjs/common';
import { Prisma, type ProjectStatus } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';

export const transitions = {
  PLANNING: ['ACTIVE', 'CANCELLED'],
  ACTIVE: ['ON_HOLD', 'COMPLETED', 'CANCELLED'],
  ON_HOLD: ['ACTIVE', 'CANCELLED'],
  COMPLETED: ['ARCHIVED'],
  CANCELLED: ['ARCHIVED'],
  ARCHIVED: [],
} as const satisfies Record<ProjectStatus, readonly ProjectStatus[]>;

type Operation = 'initiate' | 'settle' | 'configure';

export function assertProjectOperation(
  project: { status: ProjectStatus },
  operation: Operation,
) {
  if (!projectAllowsOperation(project.status, operation))
    throw new ConflictException(
      `Cannot ${operation} while the project is ${project.status}`,
    );
}

export function projectAllowsOperation(status: ProjectStatus, operation: Operation) {
  if (operation === 'initiate') return status === 'ACTIVE';
  if (operation === 'settle') return status !== 'ARCHIVED';
  return status === 'PLANNING' || status === 'ACTIVE' || status === 'ON_HOLD';
}

// Use inside the same Serializable transaction as the operation.
export async function assertProjectOperations(
  tx: Prisma.TransactionClient,
  projectIds: readonly (string | null | undefined)[],
  operation: Operation,
) {
  const ids = [...new Set(projectIds.filter((id): id is string => !!id))];
  if (!ids.length) return;
  const projects = await tx.project.findMany({
    where: { id: { in: ids } },
    select: { status: true },
  });
  if (projects.length !== ids.length)
    throw new ConflictException('An operational project no longer exists');
  for (const project of projects) assertProjectOperation(project, operation);
}

export function databaseCode(error: unknown, code: string) {
  if (!error || typeof error !== 'object') return false;
  if ('code' in error && error.code === code) return true;
  if (code !== 'P2034') return false;

  // The PostgreSQL adapter can hand the original error through on COMMIT.
  const cause = 'cause' in error ? error.cause : undefined;
  if (
    cause &&
    typeof cause === 'object' &&
    'kind' in cause &&
    cause.kind === 'TransactionWriteConflict'
  )
    return true;
  const meta = 'meta' in error ? error.meta : undefined;
  return !!(
    meta &&
    typeof meta === 'object' &&
    'code' in meta &&
    typeof meta.code === 'string' &&
    ['40001', '40P01'].includes(meta.code)
  );
}

export async function serializable<T>(
  prisma: PrismaService,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await prisma.$transaction(work, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: 15000,
      });
    } catch (error) {
      if (!databaseCode(error, 'P2034')) throw error;
    }
  }
  throw new ConflictException(
    'The operation conflicted with another update. Try again.',
  );
}

type OperationalLocation = {
  isActive: boolean;
  site: { status: string; projectId: string } | null;
  warehouse: { isActive: boolean; projectId: string | null } | null;
};

export function ownerProjectId(location: OperationalLocation) {
  return location.site?.projectId ?? location.warehouse?.projectId ?? undefined;
}

export function assertLocationAcceptsActivity(location: OperationalLocation) {
  if (!locationAcceptsActivity(location)) {
    throw new ConflictException(
      'Inventory location, site, or warehouse is inactive',
    );
  }
}

export function locationAcceptsActivity(location: OperationalLocation) {
  return location.isActive &&
    (!location.site || location.site.status === 'ACTIVE') &&
    (!location.warehouse || location.warehouse.isActive);
}
