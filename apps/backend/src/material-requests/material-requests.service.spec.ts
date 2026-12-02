import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthorizationService } from '../auth/authorization.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { MaterialRequestsService } from './material-requests.service.js';

function fixture(activeReservations = 0) {
  const request = {
    id: 'request',
    siteId: 'site',
    projectId: 'project',
    companyId: 'company',
    status: 'PARTIALLY_FULFILLED',
    project: { companyId: 'company', status: 'ON_HOLD' },
    site: { projectId: 'project' },
  };
  const cancellation = {
    id: request.id,
    companyId: request.companyId,
    projectId: request.projectId,
    status: 'CANCELLED',
  };
  const tx = {
    materialRequest: {
      findUnique: vi.fn().mockResolvedValue(request),
      update: vi.fn().mockResolvedValue(cancellation),
    },
    reservation: {
      count: vi.fn().mockResolvedValue(activeReservations),
      update: vi.fn(),
      delete: vi.fn(),
    },
    transfer: { count: vi.fn().mockResolvedValue(0) },
    materialRequestItem: { count: vi.fn().mockResolvedValue(1) },
    auditLog: { create: vi.fn() },
  };
  const db = {
    $transaction: (work: (transaction: typeof tx) => unknown) => work(tx),
  };
  const auth = { assertPermission: vi.fn() };
  const service = new MaterialRequestsService(
    db as unknown as PrismaService,
    auth as unknown as AuthorizationService,
  );
  return { service, tx, auth };
}

describe('material request cancellation', () => {
  it('settles a partially fulfilled request on hold while retaining the consumed fulfillment records', async () => {
    const { service, auth, tx } = fixture();
    await expect(service.cancel('request', 'actor')).resolves.toMatchObject({
      status: 'CANCELLED',
    });
    expect(auth.assertPermission).toHaveBeenCalledWith(
      'actor',
      'material_requests.cancel',
      { companyId: 'company', projectId: 'project', siteId: 'site' },
      tx,
    );
    expect(tx.materialRequestItem.count).toHaveBeenCalledWith({
      where: {
        requestId: 'request',
        reservations: { some: { status: 'CONSUMED' } },
      },
    });
    expect(tx.reservation.update).not.toHaveBeenCalled();
    expect(tx.reservation.delete).not.toHaveBeenCalled();
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'MATERIAL_REQUEST_CANCELLED',
        previousValues: expect.objectContaining({
          status: 'PARTIALLY_FULFILLED',
          fulfilledItems: 1,
        }),
        newValues: expect.objectContaining({
          status: 'CANCELLED',
          fulfilledItems: 1,
        }),
      }),
    });
  });

  it('blocks cancellation while a reservation remains active', async () => {
    const { service, tx } = fixture(1);
    await expect(service.cancel('request', 'actor')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(tx.materialRequest.update).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });
});
