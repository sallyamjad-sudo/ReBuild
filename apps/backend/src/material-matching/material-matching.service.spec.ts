import type { AuthorizationService } from '../auth/authorization.service.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { MaterialMatchingService } from './material-matching.service.js';
import { SemanticMatchingProvider } from './semantic-matching.provider.js';

const D = (value: number | string) => new Prisma.Decimal(value);
const requestItemId = 'e1c02942-92f5-40de-8a3c-95047a190fbb';
const projectId = '554967ee-95e9-4ffe-8efc-3c96ce271d2e';
const siteId = '9c8fa6b7-dd29-4b2a-b276-a9c7b590c1cd';
const companyId = '613b56b1-e554-4b32-a9b4-223466442362';
const materialId = '3832c28d-5111-43bf-9770-82bf4bc55e55';
const batch1 = 'f78e365a-d8d9-432d-bad6-d3d931f46313';
const batch2 = '4ceb61cb-575b-43cd-9730-40dddd8521d2';

function stock(id: string, batchId: string, quantity: number | string, options: {
  sameSite?: boolean;
  expiresAt?: Date | null;
} = {}) {
  return {
    id,
    batchId,
    usableQuantity: D(quantity),
    damagedQuantity: D(0),
    quarantinedQuantity: D(0),
    projectAllocations: [],
    reservations: [],
    batch: {
      batchCode: batchId === batch1 ? 'BATCH-001' : 'BATCH-002',
      expiresAt: options.expiresAt ?? null,
    },
    location: {
      siteId: options.sameSite === false ? 'f35ae95c-1f8f-4d2b-a492-b16d2df07f7f' : siteId,
      site: { status: 'ACTIVE', latitude: null, longitude: null },
      warehouse: null,
    },
  };
}

function ledger(quantity: number, batchId = batch1) {
  return { quantity: D(quantity), inventoryStock: { batchId, batch: { materialId }, location: { companyId } } };
}

describe('MaterialMatchingService', () => {
  let service: MaterialMatchingService;
  let tx: any;
  let prisma: any;
  const embed = vi.fn();

  beforeEach(() => {
    embed.mockReset();
    tx = {
      materialRequestItem: {
        findUnique: vi.fn().mockResolvedValue({
          id: requestItemId,
          materialId,
          requestedQuantity: D(100),
          unit: 'm3',
          materialDemands: [], singleBatchOnly: false,
          technicalRequirements: null,
          material: { isActive: true, baseUnit: 'm3', name: 'Concrete', categoryId: 'concrete',
            category: { isActive: true, name: 'Concrete', categoryAttributes: [] }, materialAttributeValues: [] },
          request: {
            status: 'SUBMITTED', projectId, siteId, companyId,
          },
        }),
      },
      project: { findUnique: vi.fn().mockResolvedValue({ id: projectId, companyId, status: 'ACTIVE' }) },
      site: { findUnique: vi.fn().mockResolvedValue({ id: siteId, projectId, status: 'ACTIVE', latitude: null, longitude: null }) },
      inventoryStock: { findMany: vi.fn().mockResolvedValue([]) },
      reservation: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      matchResult: {
        create: vi.fn().mockImplementation(async ({ data }: any) => data),
      },
    };
    prisma = {
      $transaction: vi.fn().mockImplementation((callback: any) => callback(tx)),
    };
    service = new MaterialMatchingService(prisma as PrismaService,
      { assertPermission: vi.fn(), grants: vi.fn().mockResolvedValue([{ companyId }]) } as unknown as AuthorizationService,
      { embed, status: () => ({ state: 'READY' }) } as unknown as SemanticMatchingProvider);
  });

  const run = async () => (await service.runMatching(requestItemId, 'fixture-user')) as any;
  const proposed = (result: any) => result.matchCandidates.create.map((c: any) =>
    ({ stockId: c.inventoryStockId, qty: c.proposedQuantity.toString() }));

  it('FULL_MATCH: covers the full demand', async () => {
    tx.inventoryStock.findMany.mockResolvedValue([stock('s1', batch1, 110)]);
    const result = await run();
    expect(result.status).toBe('FULL_MATCH');
    expect(result.proposedCoveredQuantity.toString()).toBe('100');
    expect(result.remainingQuantity.toString()).toBe('0');
    expect(proposed(result)).toEqual([{ stockId: 's1', qty: '100' }]);
  });

  it('PARTIAL_MATCH: reports the remaining demand', async () => {
    tx.inventoryStock.findMany.mockResolvedValue([stock('s1', batch1, 70)]);
    const result = await run();
    expect(result.status).toBe('PARTIAL_MATCH');
    expect(result.proposedCoveredQuantity.toString()).toBe('70');
    expect(result.remainingQuantity.toString()).toBe('30');
  });

  it('NO_MATCH: returns no candidates when there is no stock', async () => {
    const result = await run();
    expect(result.status).toBe('NO_MATCH');
    expect(result.proposedCoveredQuantity.toString()).toBe('0');
    expect(result.matchCandidates.create).toEqual([]);
  });

  it('singleBatchOnly: combines the same batch across sites', async () => {
    const item = await tx.materialRequestItem.findUnique();
    tx.materialRequestItem.findUnique.mockResolvedValue({ ...item, singleBatchOnly: true });
    tx.inventoryStock.findMany.mockResolvedValue([
      stock('s1', batch1, 70),
      stock('s2', batch2, 90),
      stock('s3', batch2, 20, { sameSite: false }),
    ]);
    const result = await run();
    expect(result.status).toBe('FULL_MATCH');
    expect(proposed(result)).toEqual([
      { stockId: 's2', qty: '90' },
      { stockId: 's1', qty: '0' },
      { stockId: 's3', qty: '10' },
    ]);
  });

  it('deducts ACTIVE reservations from eligible stock', async () => {
    tx.inventoryStock.findMany.mockResolvedValue([{ ...stock('s1', batch1, 90), reservations: [{
      projectAllocationId: null, quantity: D(30), requestItem: { request: { companyId, projectId } },
    }] }]);
    const result = await run();
    expect(result.status).toBe('PARTIAL_MATCH');
    expect(result.proposedCoveredQuantity.toString()).toBe('60');
    expect(result.matchCandidates.create[0].eligibleQuantity.toString()).toBe('60');
  });

  it('makes own project allocations available but excludes other project allocations', async () => {
    tx.inventoryStock.findMany.mockResolvedValue([{ ...stock('s1', batch1, 90), projectAllocations: [
      { id: 'own', projectId, quantity: D(40), project: { companyId } },
      { id: 'other', projectId: 'ac1f4350-7ec1-472c-b607-e25744551ace', quantity: D(30), project: { companyId } },
    ] }]);
    const result = await run();
    expect(result.proposedCoveredQuantity.toString()).toBe('60');
    expect(result.matchCandidates.create[0].explanation.availableWithoutAllocation).toBe('20');
    expect(result.matchCandidates.create[0].explanation.availableFromProjectAllocations).toBe('40');
  });

  it('excludes expired batches, even with large quantities', async () => {
    tx.inventoryStock.findMany.mockResolvedValue([
      stock('expired', batch1, 200, { expiresAt: new Date('2025-01-01T00:00:00.000Z') }),
      stock('valid', batch2, 70),
    ]);
    const result = await run();
    expect(result.status).toBe('PARTIAL_MATCH');
    expect(proposed(result)).toEqual([{ stockId: 'valid', qty: '70' }]);
  });

  it('subtracts reservations on this request from remaining demand', async () => {
    tx.inventoryStock.findMany.mockResolvedValue([stock('s1', batch1, 70)]);
    tx.reservation.findMany.mockResolvedValue([ledger(25)]);
    const result = await run();
    expect(result.requestedQuantity.toString()).toBe('75');
    expect(result.remainingQuantity.toString()).toBe('5');
  });

  it('rejects invalid UUIDs before querying Prisma', async () => {
    await expect(service.runMatching('invalid', 'fixture-user')).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects requests that are not submitted', async () => {
    const item = await tx.materialRequestItem.findUnique();
    tx.materialRequestItem.findUnique.mockResolvedValue({
      ...item, request: { ...item.request, status: 'DRAFT' },
    });
    await expect(run()).rejects.toBeInstanceOf(ConflictException);
  });

  it('throws NotFoundException when the item does not exist', async () => {
    tx.materialRequestItem.findUnique.mockResolvedValue(null);
    await expect(run()).rejects.toBeInstanceOf(NotFoundException);
  });

  it('uses Serializable isolation for matching transactions', async () => {
    await run();
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    });
  });

  it('keeps all eligible exact stocks and stores expiration even when one stock covers all demand', async () => {
    tx.inventoryStock.findMany.mockResolvedValue([stock('s1', batch1, 110), stock('s2', batch2, 40)]);
    const result = await run();
    expect(result.expiresAt.getTime() - result.executedAt.getTime()).toBe(900_000);
    expect(result.matchCandidates.create.map(({ inventoryStockId, rank }: any) => [inventoryStockId, rank])).toEqual([['s1', 1], ['s2', 2]]);
    expect(proposed(result).at(-1)).toEqual({ stockId: 's2', qty: '0' });
  });

  it('excludes incompatible batches from downstream candidates when a batch is already committed', async () => {
    const item = await tx.materialRequestItem.findUnique();
    tx.materialRequestItem.findUnique.mockResolvedValue({ ...item, singleBatchOnly: true });
    tx.reservation.findMany.mockResolvedValue([ledger(25)]);
    tx.inventoryStock.findMany.mockResolvedValue([stock('s1', batch1, 20), stock('s2', batch2, 100)]);
    expect(proposed(await run())).toEqual([{ stockId: 's1', qty: '20' }]);
    expect(tx.inventoryStock.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ batchId: batch1 }),
    }));
  });

  it('does not store fully covered demand', async () => {
    tx.reservation.findMany.mockResolvedValue([ledger(100)]);
    expect(await run()).toMatchObject({ status: 'ALREADY_COVERED', id: null });
    expect(tx.matchResult.create).not.toHaveBeenCalled();
  });

  it('proposes quantities at the full supported precision', async () => {
    const item = await tx.materialRequestItem.findUnique();
    tx.materialRequestItem.findUnique.mockResolvedValue({ ...item, requestedQuantity: D('999999999999999.999') });
    tx.inventoryStock.findMany.mockResolvedValue([stock('s1', batch1, '999999999999999.998')]);
    expect((await run()).remainingQuantity.toString()).toBe('0.001');
  });

  it('falls back to complete Standard scoring when inference fails', async () => {
    embed.mockRejectedValue(new Error('Model unavailable'));
    tx.inventoryStock.findMany.mockResolvedValue([stock('s1', batch1, 100)]);
    const standard = await run();
    const ai = await service.runMatching(requestItemId, 'fixture-user', 'AI_ASSISTED') as any;
    expect(ai.metadata).toMatchObject({ actualMode: 'STANDARD', requestedMode: 'AI_ASSISTED', fallbackReason: 'Model unavailable' });
    expect(ai.matchCandidates.create[0].matchScore).toEqual(standard.matchCandidates.create[0].matchScore);
    expect(ai.matchCandidates.create[0].explanation.semanticCosine).toBeNull();
  });

  it('compares controlled embeddings using the same snapshot without persisting results', async () => {
    const vector = Float32Array.of(1, 0);
    embed.mockResolvedValue([vector, vector]);
    tx.inventoryStock.findMany.mockResolvedValue([stock('s1', batch1, 100)]);
    const comparison = await service.compare(requestItemId, 'fixture-user');
    expect(comparison.aiAssisted.matchCandidates[0].explanation.semanticCosine).toBe(1);
    expect(comparison.standard.matchCandidates[0].explanation.semanticCosine).toBeNull();
    expect(comparison.standard.executedAt).toBe(comparison.aiAssisted.executedAt);
    expect(tx.matchResult.create).not.toHaveBeenCalled();
  });
});
