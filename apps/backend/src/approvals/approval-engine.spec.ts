import { randomUUID } from 'node:crypto';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthorizationService } from '../auth/authorization.service.js';
import {
  transitionApproval,
  type ApprovalExecutor,
  type ApprovalOperation,
} from './approval-engine.js';
import { authorityCodes } from './approval-permissions.js';
import { workflowInput } from './workflows.service.js';

describe('workflow input', () => {
  it('assigns contiguous order from the submitted step sequence', () => {
    const permitted = randomUUID();
    const step = {
      name: 'Second',
      requiredPermissionId: permitted,
      minimumApprovals: 2,
      isRequired: true,
    };
    expect(
      workflowInput({
        name: ' Review ',
        operationType: 'STOCK_ADJUSTMENT',
        steps: [{ ...step, name: 'First', isRequired: false }, step],
      }),
    ).toMatchObject({
      name: 'Review',
      steps: [
        { name: 'First', stepOrder: 1, isRequired: false },
        { name: 'Second', stepOrder: 2, minimumApprovals: 2 },
      ],
    });
  });

  it.each([0, -1, 1.5, '2', undefined, 2147483648])(
    'rejects unsupported approval counts (%s)',
    (minimumApprovals) => {
      expect(() =>
        workflowInput({
          name: 'Review',
          operationType: 'TRANSFER',
          steps: [
            {
              name: 'Inspect',
              requiredPermissionId: randomUUID(),
              minimumApprovals,
              isRequired: true,
            },
          ],
        }),
      ).toThrow('positive integer');
    },
  );
});

describe('trusted operation scopes', () => {
  const companyId = randomUUID();
  const operation: ApprovalOperation = {
    type: 'TRANSFER',
    id: randomUUID(),
    requesterId: randomUUID(),
    scopes: [
      { companyId, projectId: randomUUID() },
      { companyId, projectId: randomUUID() },
    ],
  };
  const actor = randomUUID();
  function fixture() {
    const scopeCheck = vi.fn();
    const execute = vi.fn();
    const auth = {
      assertPermissions: scopeCheck,
    } as unknown as AuthorizationService;
    const executor = { prepare: execute, close: vi.fn() } as ApprovalExecutor;
    const [permissionCode] = authorityCodes('TRANSFER');
    const stage = {
      id: randomUUID(),
      status: 'ACTIVE',
      stepOrder: 1,
      permissionCode,
    };
    const request = {
      engineManaged: true,
      operationId: operation.id,
      operationType: operation.type,
      requestedById: operation.requesterId,
      workflow: { companyId, operationType: operation.type },
      currentStepOrder: 1,
      status: 'PENDING',
      approvalStepInstances: [stage],
    } as Parameters<typeof transitionApproval>[2];
    const tx = {} as Parameters<typeof transitionApproval>[0];
    const decide = (resolvedOperation = operation) =>
      transitionApproval(
        tx,
        auth,
        request,
        resolvedOperation,
        executor,
        actor,
        { type: 'APPROVED', stepId: stage.id },
      );
    return { scopeCheck, execute, decide, request };
  }

  it('requires current authority at both ends before mutating a transfer', async () => {
    const { scopeCheck, execute, decide } = fixture();
    scopeCheck
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new ForbiddenException());
    await expect(decide()).rejects.toBeInstanceOf(ForbiddenException);
    expect(scopeCheck.mock.calls.map((args) => args[2])).toEqual(
      operation.scopes,
    );
    expect(execute).not.toHaveBeenCalled();
  });

  it('rejects cross-company and terminal requests before action authorization', async () => {
    const { scopeCheck, request, decide } = fixture();
    await expect(
      decide({
        ...operation,
        scopes: [...operation.scopes, { companyId: randomUUID() }],
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    request.status = 'REJECTED';
    await expect(decide()).rejects.toBeInstanceOf(ConflictException);
    expect(scopeCheck).not.toHaveBeenCalled();
  });
});
