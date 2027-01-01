/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * A pause against the real queue and worker: on a real Redis and Postgres, with a local stand-in
 * for DeviantArt. Needs an empty Redis database and an empty, migrated one:
 *   INTEGRATION_REDIS_URL=redis://localhost:6379/15 INTEGRATION_DATABASE_URL=postgresql://... \
 *     pnpm --filter isekai-publisher exec vitest run pause.integration
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { endPause, savePause } from '@isekai/shared';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addArtist, addImage, clearDatabase } from '../test-helpers/postgres-artist.js';

const redisUrl = process.env.INTEGRATION_REDIS_URL;
const databaseUrl = vi.hoisted(() => {
  Object.assign(process.env, {
    REDIS_URL: process.env.INTEGRATION_REDIS_URL,
    PUBLISHER_LIMITER_MAX: '50',
    RATE_LIMITER_ENABLED: 'false',
    METRICS_ENABLED: 'false',
  });
  const url = process.env.INTEGRATION_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return url;
});
vi.mock('@isekai/shared/storage', () => ({
  getS3Client: () => ({ send: async () => ({ Body: [new Uint8Array([1, 2, 3])] }) }),
  getStorageConfig: () => ({ bucketName: 'test' }),
}));
vi.mock('./storage-cleanup.js', () => ({ queueStorageCleanup: async () => {} }));

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const MINUTE = 60_000;

describe.skipIf(!redisUrl || !databaseUrl)('pausing with a real queue', () => {
  const realFetch = globalThis.fetch;
  let redis: Redis;
  let server: Server;
  let prisma: any;
  let queues: typeof import('./deviation-publisher.js');
  /** How many posts were made public. */
  let sent = 0;
  let whileSending: () => Promise<void> = async () => {};

  beforeAll(async () => {
    redis = new Redis(redisUrl!);
    if ((await redis.dbsize()) > 0) {
      await redis.quit();
      throw new Error('INTEGRATION_REDIS_URL must point to an empty Redis database');
    }
    server = createServer((request, response) => {
      request.resume();
      request.on('end', async () => {
        const reply = (body: object) => {
          response.writeHead(200, { 'Content-Type': 'application/json' });
          response.end(JSON.stringify(body));
        };
        if (request.url!.endsWith('/stash/submit')) return reply({ itemid: 1 });
        await whileSending();
        sent++;
        reply({ deviationid: `da-${sent}`, url: 'https://example.com' });
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
      realFetch(url.replace('https://www.deviantart.com', base), init)
    );
    for (const method of ['log', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation(() => {});
    }
    ({ prisma } = await import('../db/index.js'));
    queues = await import('./deviation-publisher.js');
    await queues.deviationPublisherWorker.waitUntilReady();
  });

  afterAll(async () => {
    await queues?.deviationPublisherWorker.close();
    await queues?.deviationPublisherQueue.close();
    if (queues) await redis.flushdb();
    if (redis.status !== 'end') await redis.quit();
    server?.close();
    if (prisma) {
      await clearDatabase(prisma);
      await prisma.$disconnect();
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  beforeEach(async () => {
    await clearDatabase(prisma);
    await addArtist(prisma);
    sent = 0;
    whileSending = async () => {};
  });

  async function schedule(id: string, inMs: number, fields: object = {}) {
    const time = new Date(Date.now() + inMs);
    const dates = { scheduledAt: time, actualPublishAt: time };
    await addImage(prisma, id, { status: 'scheduled', ...dates, ...fields });
    await queues.scheduleDeviation(id, 'artist', time, 'single');
  }
  const find = (id: string) => prisma.deviation.findUnique({ where: { id } });
  const jobOf = async (id: string) =>
    (await queues.deviationPublisherQueue.getJob(`deviation-${id}`))!;
  const until = (check: () => Promise<void>) => vi.waitFor(check, { timeout: 8_000, interval: 25 });

  it('holds a post that is due one second later, and moves it when it ends', async () => {
    await schedule('held', 1_000);
    await savePause(prisma, 'artist', null, new Date());
    await until(async () => expect(await (await jobOf('held')).getState()).toBe('completed'));
    await sleep(300);
    expect(sent).toBe(0);
    expect(await find('held')).toMatchObject({ status: 'scheduled', retryCount: 0 });

    // Recovery leaves it alone too
    const hourAgo = new Date(Date.now() - 60 * MINUTE);
    await prisma.deviation.updateMany({ data: { actualPublishAt: hourAgo } });
    const { runPastDueRecovery } = await import('../jobs/past-due-recovery.js');
    await runPastDueRecovery();
    expect(await (await jobOf('held')).getState()).toBe('completed');

    const clock = { now: new Date(), timeZone: 'Asia/Jakarta' };
    const [moved] = (await endPause(prisma, 'artist', clock))!;
    await queues.scheduleDeviation(moved.id, moved.userId, moved.at, moved.uploadMode);
    const job = await jobOf('held');
    expect(await job.getState()).toBe('delayed');
    expect(job.delay).toBeGreaterThan(3.9 * MINUTE);
    expect(sent).toBe(0);
  }, 20_000);

  it('does not send a post before its new time, when its old job is still there', async () => {
    await schedule('moved', 300);
    const later = new Date(Date.now() + 60 * MINUTE);
    await prisma.deviation.updateMany({ data: { actualPublishAt: later } });
    await until(async () => {
      const job = await jobOf('moved');
      expect(await job.getState()).toBe('delayed');
      expect(job.delay).toBeGreaterThan(59 * MINUTE);
    });
    expect(sent).toBe(0);
    expect(await find('moved')).toMatchObject({ status: 'scheduled', retryCount: 0 });
  }, 20_000);

  it('lets a post finish that is being sent when it starts', async () => {
    whileSending = () => savePause(prisma, 'artist', null, new Date());
    await schedule('sending', 0);
    await until(async () => expect((await find('sending')).status).toBe('published'));
    expect(sent).toBe(1);
  }, 20_000);

  it('makes a private copy without showing it to anyone', async () => {
    await schedule('copy', 0, { stashOnly: true, automationId: null });
    await until(async () => expect((await find('copy')).status).toBe('draft'));
    expect(await find('copy')).toMatchObject({ stashItemId: '1', stashOnly: false });
    expect(sent).toBe(0);
  }, 20_000);
});
