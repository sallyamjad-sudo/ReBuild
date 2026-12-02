import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';

export const batchCreatedAction = 'MATERIAL_BATCH_CREATED';

export async function assertBatchCanEnterCompany(
  tx: Prisma.TransactionClient,
  batch: { id: string; supplier: { companyId: string; status: string } | null },
  companyId: string,
) {
  if (batch.supplier) {
    if (
      batch.supplier.companyId !== companyId ||
      batch.supplier.status !== 'ACTIVE'
    ) {
      throw new BadRequestException(
        'The batch supplier is unavailable for this company',
      );
    }
    return;
  }
  const origin = await tx.auditLog.findFirst({
    where: {
      entityId: batch.id,
      entityType: 'MaterialBatch',
      action: batchCreatedAction,
    },
    select: { companyId: true },
  });
  if (origin) {
    if (origin.companyId !== companyId)
      throw new BadRequestException('Batch belongs to a different company');
    return;
  }
  const local = await tx.inventoryStock.findFirst({
    where: { batchId: batch.id, location: { companyId } },
    select: { id: true },
  });
  if (!local)
    throw new BadRequestException(
      'Legacy batch ownership must be verified before creating stock',
    );
}
