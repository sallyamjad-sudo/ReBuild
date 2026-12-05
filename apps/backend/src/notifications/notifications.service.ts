import { Injectable } from '@nestjs/common';
import {
  AuthorizationService,
  type PermissionScope,
} from '../auth/authorization.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

const messages: Record<string, string> = {
  TRANSFER_APPROVAL_REQUESTED: 'A transfer needs your approval.',
  TRANSFER_APPROVED: 'Your transfer was approved and can be prepared.',
  TRANSFER_REJECTED: 'Your transfer approval was rejected or cancelled.',
  TRANSFER_READY: 'Your assigned shipment is ready to collect.',
  TRANSFER_STARTED: 'A shipment has started its trip.',
  TRANSFER_DELAYED: 'A shipment has passed its estimated arrival time.',
  TRANSFER_ARRIVED:
    'A shipment arrived. Verify quantities and confirm receipt.',
  TRANSFER_DEMO_ARRIVED:
    'A demo shipment arrived. Review and confirm receipt in the QA workspace.',
  TRANSFER_PARTIAL_RECEIPT: 'A partial shipment receipt was recorded.',
  TRANSFER_DAMAGE_RECEIVED: 'A receipt includes damaged material.',
  TRANSFER_RECEIVED: 'Shipment receipt is complete.',
  TRANSFER_CANCELLED: 'A shipment was cancelled.',
  TRANSFER_UNASSIGNED: 'Your shipment assignment changed.',
};
type Resource = 'APPROVAL' | 'TRANSFER' | 'DRIVER';

@Injectable()
export class NotificationsService {
  constructor(
    private readonly db: PrismaService,
    private readonly auth: AuthorizationService,
  ) {}

  // Callers pass verified operation scopes. These users meet every requested scope and authority.
  async recipients(
    tx: Prisma.TransactionClient,
    scopes: readonly PermissionScope[],
    codes: readonly string[],
  ) {
    const companyId = scopes[0]?.companyId;
    if (!companyId || scopes.some((scope) => scope.companyId !== companyId))
      return [];
    const members = await tx.companyMember.findMany({
      where: {
        companyId,
        status: 'ACTIVE',
        user: { status: 'ACTIVE' },
        roleAssignments: {
          some: {
            isActive: true,
            role: {
              isActive: true,
              rolePermissions: {
                some: {
                  permission: { code: { in: [...codes] }, isActive: true },
                },
              },
            },
          },
        },
      },
      select: { userId: true },
    });
    const authorized: string[] = [];
    for (const { userId } of members) {
      const grants = await this.auth.grants(userId, codes, tx, companyId);
      if (
        scopes.every((scope) =>
          codes.every((code) =>
            grants.some(
              (grant) => grant.code === code && this.auth.applies(grant, scope),
            ),
          ),
        )
      )
        authorized.push(userId);
    }
    return authorized;
  }

  async enqueue(
    tx: Prisma.TransactionClient,
    input: {
      companyId: string;
      eventType: string;
      eventKey: string;
      resourceType: Resource;
      resourceId: string;
      requestItemId?: string;
      recipientIds: readonly string[];
    },
  ) {
    const { recipientIds, ...event } = input;
    const members = await tx.companyMember.findMany({
      where: {
        companyId: event.companyId,
        userId: { in: [...new Set(recipientIds)] },
        status: 'ACTIVE',
        user: { status: 'ACTIVE' },
        company: { status: 'ACTIVE' },
      },
      select: { userId: true },
    });
    if (members.length)
      await tx.notification.createMany({
        data: members.map(({ userId }) => ({ ...event, userId })),
        skipDuplicates: true,
      });
  }

  private async visible(actor: string) {
    const memberships = await this.db.companyMember.findMany({
      where: { userId: actor, status: 'ACTIVE', company: { status: 'ACTIVE' } },
      select: { companyId: true },
    });
    return {
      userId: actor,
      companyId: { in: memberships.map((row) => row.companyId) },
    };
  }

  async list(actor: string, page: number) {
    const where = await this.visible(actor);
    const [rows, unread] = await Promise.all([
      this.db.notification.findMany({
        where,
        take: 21,
        skip: (page - 1) * 20,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      this.db.notification.count({ where: { ...where, readAt: null } }),
    ]);
    return {
      unread,
      hasMore: rows.length > 20,
      items: rows.slice(0, 20).map((row) => {
        const {
          id,
          eventType,
          createdAt,
          readAt,
          resourceId,
          requestItemId,
          resourceType,
        } = row;
        const href =
          eventType === 'TRANSFER_UNASSIGNED'
            ? null
            : resourceType === 'APPROVAL'
              ? '/approvals/requests/' + resourceId
              : resourceType === 'DRIVER'
                ? '/driver?shipment=' + resourceId
                : resourceType === 'TRANSFER' && requestItemId
                  ? '/transfer-logistics/' +
                    requestItemId +
                    '?shipment=' +
                    resourceId
                  : null;
        return {
          id,
          eventType,
          createdAt,
          readAt,
          href,
          resourceId,
          resourceType,
          message: messages[eventType] ?? 'You have a ReBuild update.',
        };
      }),
    };
  }

  async read(actor: string, id?: string) {
    const where = await this.visible(actor);
    await this.db.notification.updateMany({
      where: { ...where, id, readAt: null },
      data: { readAt: new Date() },
    });
    return { ok: true };
  }
}
