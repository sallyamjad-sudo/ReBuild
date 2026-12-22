import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  OnApplicationBootstrap,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  sendNotification,
  setVapidDetails,
  type PushSubscription,
} from 'web-push';
import { PrismaService } from '../prisma/prisma.service.js';
import { fields } from '../projects/project-input.js';

@Injectable()
export class PushTransport {
  readonly send = sendNotification;
}

export function validPushEndpoint(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    const host = url.hostname;
    const trusted =
      host === 'fcm.googleapis.com' ||
      host === 'updates.push.services.mozilla.com' ||
      host.endsWith('.push.services.mozilla.com') ||
      host === 'web.push.apple.com' ||
      host.endsWith('.push.apple.com') ||
      host.endsWith('.notify.windows.com');
    return (
      trusted &&
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.hash &&
      url.pathname.length > 1
    );
  } catch {
    return false;
  }
}

export function subscriptionInput(input: unknown): PushSubscription {
  const body = fields(input, ['endpoint', 'keys', 'expirationTime']);
  const { p256dh, auth } = fields(body.keys, ['p256dh', 'auth']);
  if (
    !validPushEndpoint(body.endpoint) ||
    typeof p256dh !== 'string' ||
    typeof auth !== 'string' ||
    !/^[A-Za-z0-9_-]{87}$/.test(p256dh) ||
    !/^[A-Za-z0-9_-]{22}$/.test(auth)
  )
    throw new BadRequestException('Invalid Web Push subscription');
  return { endpoint: body.endpoint as string, keys: { p256dh, auth } };
}

@Injectable()
export class WebPushService implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private draining = false;
  constructor(
    private readonly db: PrismaService,
    private readonly transport: PushTransport,
  ) {}

  private config() {
    const {
      WEB_PUSH_VAPID_PUBLIC_KEY: publicKey,
      WEB_PUSH_VAPID_PRIVATE_KEY: privateKey,
      WEB_PUSH_VAPID_SUBJECT: subject,
    } = process.env;
    if (!publicKey || !privateKey || !subject) return null;
    try {
      setVapidDetails(subject, publicKey, privateKey);
      return { publicKey, privateKey, subject };
    } catch {
      return null;
    }
  }

  publicKey() {
    return { publicKey: this.config()?.publicKey ?? null };
  }

  private digest(value: string) {
    return createHash('sha256').update(value).digest('hex');
  }
  private key(privateKey: string) {
    return createHash('sha256')
      .update('rebuild-subscription-storage-v1:' + privateKey)
      .digest();
  }

  async subscribe(actor: string, input: unknown) {
    const config = this.config();
    if (!config)
      throw new ServiceUnavailableException('Web Push is unavailable');
    const subscription = subscriptionInput(input);
    const endpointHash = this.digest(subscription.endpoint);
    const iv = randomBytes(12);
    const cipher = createCipheriv(
      'aes-256-gcm',
      this.key(config.privateKey),
      iv,
    );
    cipher.setAAD(Buffer.from(actor + ':' + endpointHash));
    const encrypted = Buffer.concat([
      cipher.update(JSON.stringify(subscription)),
      cipher.final(),
    ]);
    const encryptedSubscription = Buffer.concat([
      iv,
      cipher.getAuthTag(),
      encrypted,
    ]).toString('base64');
    // The digest is globally unique. An existing endpoint cannot be taken over by another account.
    await this.db.webPushSubscription.createMany({
      data: { userId: actor, endpointHash, encryptedSubscription },
      skipDuplicates: true,
    });
    const updated = await this.db.webPushSubscription.updateMany({
      where: { userId: actor, endpointHash },
      data: { encryptedSubscription },
    });
    if (!updated.count)
      throw new ConflictException(
        'Unsubscribe this device before switching ReBuild accounts',
      );
    return { ok: true };
  }

  async unsubscribe(actor: string, input: unknown) {
    const { endpoint } = fields(input, ['endpoint']);
    if (!validPushEndpoint(endpoint))
      throw new BadRequestException('Invalid Web Push endpoint');
    await this.db.webPushSubscription.deleteMany({
      where: { userId: actor, endpointHash: this.digest(endpoint as string) },
    });
    return { ok: true };
  }

  onApplicationBootstrap() {
    if (this.config() && process.env.RUN_DB_INTEGRATION !== '1') {
      this.timer = setInterval(() => {
        void this.drain().catch(() => undefined);
      }, 5000);
      this.timer.unref();
    }
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async drain() {
    const config = this.config();
    if (!config || this.draining) return;
    this.draining = true;
    try {
      const cutoff = new Date(Date.now() - 86_400_000);
      const rows = await this.db.notification.findMany({
        where: {
          readAt: null,
          pushAttemptedAt: null,
          createdAt: { gte: cutoff },
        },
        take: 20,
        orderBy: { createdAt: 'asc' },
        select: { id: true, userId: true, companyId: true, createdAt: true },
      });
      for (const row of rows) {
        // Claim once across workers. In-app delivery is already committed and survives push errors.
        const claimed = await this.db.notification.updateMany({
          where: { id: row.id, pushAttemptedAt: null, readAt: null },
          data: { pushAttemptedAt: new Date() },
        });
        if (!claimed.count) continue;
        const member = await this.db.companyMember.findFirst({
          where: {
            userId: row.userId,
            companyId: row.companyId,
            status: 'ACTIVE',
            company: { status: 'ACTIVE' },
            user: { status: 'ACTIVE' },
          },
          select: { userId: true },
        });
        if (!member) continue;
        const subscriptions = await this.db.webPushSubscription.findMany({
          where: { userId: row.userId, createdAt: { lte: row.createdAt } },
        });
        await Promise.all(
          subscriptions.map(async (record) => {
            try {
              const data = Buffer.from(record.encryptedSubscription, 'base64');
              const decrypter = createDecipheriv(
                'aes-256-gcm',
                this.key(config.privateKey),
                data.subarray(0, 12),
              );
              decrypter.setAAD(
                Buffer.from(record.userId + ':' + record.endpointHash),
              );
              decrypter.setAuthTag(data.subarray(12, 28));
              const raw = JSON.parse(
                Buffer.concat([
                  decrypter.update(data.subarray(28)),
                  decrypter.final(),
                ]).toString(),
              ) as PushSubscription;
              const subscription = subscriptionInput(raw);
              await this.transport.send(
                subscription,
                JSON.stringify({
                  title: 'ReBuild',
                  body: 'You have a new update in ReBuild.',
                }),
                { TTL: 120, timeout: 3000, vapidDetails: config },
              );
            } catch (error) {
              const status =
                error && typeof error === 'object' && 'statusCode' in error
                  ? error.statusCode
                  : undefined;
              if (status === 404 || status === 410)
                await this.db.webPushSubscription.deleteMany({
                  where: {
                    id: record.id,
                    encryptedSubscription: record.encryptedSubscription,
                  },
                });
            }
          }),
        );
      }
    } finally {
      this.draining = false;
    }
  }
}
