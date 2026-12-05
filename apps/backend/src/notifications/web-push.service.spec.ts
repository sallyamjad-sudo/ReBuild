import { afterEach, expect, it, vi } from 'vitest';
import { generateVAPIDKeys } from 'web-push';
import type { PrismaService } from '../prisma/prisma.service.js';
import { WebPushService, validPushEndpoint } from './web-push.service.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('accepts HTTPS push providers and rejects local, impersonated or credentialed endpoints', () => {
  expect(validPushEndpoint('https://fcm.googleapis.com/fcm/send/abc')).toBe(
    true,
  );
  expect(validPushEndpoint('https://web.push.apple.com/xyz')).toBe(true);
  for (const endpoint of [
    'http://fcm.googleapis.com/fcm/send/abc',
    'https://127.0.0.1/endpoint',
    'https://fcm.googleapis.com.example.invalid/abc',
    'https://user@fcm.googleapis.com/abc',
  ])
    expect(validPushEndpoint(endpoint)).toBe(false);
});

it('isolates push provider failures from persisted notifications and drops expired subscriptions', async () => {
  const vapid = generateVAPIDKeys();
  vi.stubEnv('WEB_PUSH_VAPID_SUBJECT', 'mailto:qa@example.invalid');
  vi.stubEnv('WEB_PUSH_VAPID_PUBLIC_KEY', vapid.publicKey);
  vi.stubEnv('WEB_PUSH_VAPID_PRIVATE_KEY', vapid.privateKey);
  const records: {
    id: string;
    userId: string;
    endpointHash: string;
    encryptedSubscription: string;
  }[] = [];
  const database = {
    notification: {
      findMany: vi.fn().mockResolvedValue([
        {
          id: 'notice',
          companyId: 'company',
          userId: 'driver',
          createdAt: new Date(),
        },
      ]),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    companyMember: {
      findFirst: vi.fn().mockResolvedValue({ userId: 'driver' }),
    },
    webPushSubscription: {
      createMany: vi.fn(
        ({ data }: { data: Omit<(typeof records)[number], 'id'> }) => {
          records.push({ id: String(records.length), ...data });
          return { count: 1 };
        },
      ),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findMany: vi.fn(() => records),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const send = vi.fn(async (sub: { endpoint: string }, payload: string) => {
    expect(typeof payload).toBe('string');
    throw Object.assign(new Error('Delivery failed'), {
      statusCode: sub.endpoint.endsWith('expired') ? 410 : 502,
    });
  });
  const service = new WebPushService(database as unknown as PrismaService, {
    send,
  });
  const keys = {
    p256dh: vapid.publicKey,
    auth: Buffer.alloc(16).toString('base64url'),
  };
  await service.subscribe('driver', {
    endpoint: 'https://fcm.googleapis.com/fcm/send/expired',
    keys,
  });
  await service.subscribe('driver', {
    endpoint: 'https://fcm.googleapis.com/fcm/send/down',
    keys,
  });
  await expect(service.drain()).resolves.toBeUndefined();
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0][1]).toBe(
    JSON.stringify({
      title: 'ReBuild',
      body: 'You have a new update in ReBuild.',
    }),
  );
  expect(
    database.webPushSubscription.deleteMany,
  ).toHaveBeenCalledExactlyOnceWith({
    where: { id: '0', encryptedSubscription: records[0].encryptedSubscription },
  });
  expect(database.notification.updateMany).toHaveBeenCalledOnce();
});
