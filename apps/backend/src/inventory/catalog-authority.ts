import { ForbiddenException } from '@nestjs/common';
import type { AuthorizationService } from '../auth/authorization.service.js';
import type { Prisma } from '../generated/prisma/client.js';

export function isCatalogAdministrator(
  actor: string,
  grants: Awaited<ReturnType<AuthorizationService['grants']>>,
) {
  const designated = (process.env.INVENTORY_CATALOG_ADMIN_IDS ?? '')
    .split(',')
    .map((id) => id.trim().toLowerCase());
  return (
    designated.includes(actor.toLowerCase()) &&
    grants.some(
      (grant) => grant.code === 'inventory.catalog.manage' && !grant.projectId,
    )
  );
}

export async function catalogCompany(
  actor: string,
  auth: AuthorizationService,
  tx: Prisma.TransactionClient,
) {
  const grants = await auth.grants(actor, ['inventory.catalog.manage'], tx);
  if (!isCatalogAdministrator(actor, grants))
    throw new ForbiddenException(
      'Shared catalog administrator permission is required',
    );
  return grants
    .filter(({ projectId }) => !projectId)
    .map(({ companyId }) => companyId)
    .sort()[0];
}
