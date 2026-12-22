import { Injectable } from '@nestjs/common';
import {
  AuthorizationService,
  type PermissionScope,
} from '../auth/authorization.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

const messages: Record<string, string> = {
  PURCHASE_RECEIVED: 'A purchase receipt has been recorded.',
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
  DAMAGE_REPORT: 'A damage report was recorded.',
  DAMAGE_ASSESSMENT_REQUIRED: 'Affected material needs technical assessment.',
  DAMAGE_RESERVATION: 'Damage reduced a reservation. Review the affected material request.',
  DAMAGE_ASSESSED: 'Technical assessment is complete.',
  DAMAGE_RECOVERY_PROPOSED: 'A recovery proposal needs a decision.',
  DAMAGE_WASTE_APPROVAL: 'A waste operation needs your approval.',
  DAMAGE_APPROVAL_RESULT: 'A damage operation received an approval decision.',
  DAMAGE_VERIFICATION_REQUIRED: 'Recovery needs technical verification.',
  DAMAGE_RECOVERY_COMPLETED: 'A verified recovery was completed.',
  DAMAGE_WASTE_COMPLETED: 'Recycling or disposal was confirmed.',
  DAMAGE_RESOLVED: 'All affected material in a damage report has a documented outcome.',
  DAMAGE_REPEAT_ALERT: 'Repeated damage reached the configured review threshold.',
  TRACEABILITY_REVOKED: 'A traceability identifier was revoked.',
  TRACEABILITY_REPLACED: 'A traceability identifier was replaced. Update its label.',
  TRACEABILITY_REVIEW: 'A traceability scan needs operational review.',
};
type Resource = 'PROCUREMENT' | 'APPROVAL' | 'TRANSFER' | 'DRIVER' | 'DAMAGE' | 'MATERIAL_REQUEST' | 'TRACEABILITY' | 'TRACE_ALERT';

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
          resourceType === 'PROCUREMENT'
            ? '/procurement?order=' + resourceId + '&company=' + row.companyId
            : resourceType === 'TRACEABILITY'
            ? '/traceability?identifier=' + resourceId
            : resourceType === 'TRACE_ALERT'
              ? '/traceability?tab=alerts'
              : eventType === 'TRANSFER_UNASSIGNED'
            ? null
            : resourceType === 'APPROVAL'
              ? '/approvals/requests/' + resourceId
              : resourceType === 'DRIVER'
                ? '/driver?shipment=' + resourceId
                : resourceType === 'DAMAGE'
                  ? '/damage-waste/' + resourceId
                  : resourceType === 'MATERIAL_REQUEST' && requestItemId
                    ? '/material-matching?request=' + resourceId + '&item=' + requestItemId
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
