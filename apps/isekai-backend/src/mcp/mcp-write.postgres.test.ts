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
 * The tools that change something, and the requests people answer, with the official client on a
 * real Postgres and Redis. The storage and DeviantArt are local stand-ins; the publisher is the
 * real one.
 *
 * Needs an empty, migrated database and an empty Redis, and clears both:
 *   INTEGRATION_DATABASE_URL=postgresql://... INTEGRATION_REDIS_URL=redis://... \
 *     pnpm --filter isekai-backend exec vitest run mcp-write.postgres
 */
import 'express-async-errors';
import type { Server } from 'node:http';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import express from 'express';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startFakeS3 } from '../../../../packages/shared/src/test-helpers/fake-s3.js';

const isConfigured = vi.hoisted(() => {
  const { INTEGRATION_DATABASE_URL, INTEGRATION_REDIS_URL } = process.env;
  if (!INTEGRATION_DATABASE_URL || !INTEGRATION_REDIS_URL) return false;
  Object.assign(process.env, {
    DATABASE_URL: INTEGRATION_DATABASE_URL,
    REDIS_URL: INTEGRATION_REDIS_URL,
    TZ: 'Asia/Jakarta',
    RATE_LIMITER_BASE_DELAY_MS: '1',
    METRICS_ENABLED: 'false',
  });
  return true;
});
vi.mock('../lib/env.js', () => ({
  env: { REFRESH_TOKEN_EXPIRY_DAYS: 90, DRAFT_TRASH_RETENTION_DAYS: 7 },
}));
// What stops an automation has its own tests
vi.mock('../lib/forecast.js', async (original) => ({
  ...(await original<typeof import('../lib/forecast.js')>()),
  automationStatuses: async () => new Map(),
}));
vi.mock('../lib/logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../middleware/rate-limit.js', () => ({
  agentBadKeyLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const ALL = ['edit', 'schedule', 'publish', 'automations'];
const PROTOCOLS = ['2026-07-28', '2025-11-25'] as const;
type Protocol = (typeof PROTOCOLS)[number];

/** On a whole minute, as a date and the way an agent writes it. */
const inHours = (hours: number) =>
  new Date(Math.ceil((Date.now() + hours * HOUR_MS) / MINUTE_MS) * MINUTE_MS);
const at = (hours: number) => inHours(hours).toISOString();

describe.skipIf(!isConfigured)('MCP write tools', () => {
  let prisma: any;
  let redis: Redis;
  let s3: Awaited<ReturnType<typeof startFakeS3>>;
  let server: Server;
  let url: string;
  let agentAccess: typeof import('../lib/agent-access.js');
  let queue: typeof import('../queues/deviation-publisher.js');
  let actions: typeof import('../lib/deviation-actions.js');
  let closeQueues: () => Promise<unknown>;
  const clients: Client[] = [];
  const deviantArt = vi.fn();

  async function makeKey(accountIds = ['artist'], fields: object = {}) {
    const { key, hash, prefix } = agentAccess.generateAgentKey();
    const row = await prisma.agentKey.create({
      data: {
        userId: 'admin',
        name: 'Helper',
        keyHash: hash,
        keyPrefix: prefix,
        permissions: ALL,
        callsPerMinute: 10_000,
        expiresAt: new Date(Date.now() + DAY_MS),
        accounts: { create: accountIds.map((userId) => ({ userId })) },
        ...fields,
      },
    });
    return { id: row.id as string, key };
  }

  async function connect(key: string, protocol: Protocol = '2026-07-28') {
    const client = new Client(
      { name: 'test', version: '1.0.0' },
      { versionNegotiation: { mode: protocol === '2026-07-28' ? { pin: protocol } : 'legacy' } }
    );
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${key}` } },
      })
    );
    clients.push(client);
    return client;
  }
  const connectNew = async (...args: Parameters<typeof makeKey>) =>
    connect((await makeKey(...args)).key);

  async function call(client: Client, name: string, args: object = {}) {
    const result: any = await client.callTool({ name, arguments: args as any });
    const { text } = result.content[0];
    return result.isError ? { error: text as string } : JSON.parse(text);
  }

  /** What a person does in the app. */
  async function person(userId: string, method: string, path = '', headers: object = {}) {
    const response = await fetch(`${url}/agent-requests${path}`, {
      method,
      headers: { 'X-Isekai-Account': userId, ...headers },
    });
    return { status: response.status, body: await response.json() };
  }
  const listWaiting = async (userId = 'artist') =>
    (await person(userId, 'GET', '?state=waiting')).body.items;

  let fileCount = 0;
  async function makePost(userId = 'artist', fields: Record<string, any> = {}) {
    const { files = [{}], ...data } = fields;
    return prisma.deviation.create({
      data: {
        userId,
        title: 'A picture',
        ...data,
        files: {
          create: files.map((file: object, index: number) => {
            const storageKey = `deviations/${userId}/${++fileCount}.png`;
            s3.put(storageKey);
            return {
              originalFilename: 'a.png',
              storageKey,
              storageUrl: 'x',
              mimeType: 'image/png',
              fileSize: 4,
              sortOrder: index,
              ...file,
            };
          }),
        },
      },
      include: { files: true },
    });
  }
  const scheduled = (hours: number) => ({
    status: 'scheduled',
    scheduledAt: inHours(hours),
    actualPublishAt: inHours(hours),
  });
  const getPost = (id: string) =>
    prisma.deviation.findUnique({ where: { id }, include: { files: true } });
  const withFiles = (id: string) =>
    prisma.deviation.findUnique({ where: { id }, include: actions.withFiles });
  const jobOf = (id: string) => queue.deviationPublisherQueue.getJob(`deviation-${id}`);
  const usedToday = async (keyId: string) =>
    (await prisma.agentKey.findUnique({ where: { id: keyId } })).postsUsed;

  async function makeAutomation(userId: string, fields: object = {}) {
    return prisma.automation.create({
      data: {
        userId,
        name: 'Daily',
        draftSelectionMethod: 'fifo',
        scheduleRules: { create: { type: 'fixed_time', timeOfDay: '11:00' } },
        ...fields,
      },
      include: { scheduleRules: true },
    });
  }

  beforeAll(async () => {
    redis = new Redis(process.env.INTEGRATION_REDIS_URL!);
    s3 = await startFakeS3();
    Object.assign(process.env, s3.env);
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', (input: any, init?: RequestInit) =>
      String(input?.url ?? input).startsWith('https://')
        ? deviantArt(String(input), init)
        : realFetch(input, init)
    );

    ({ prisma } = await import('../db/index.js'));
    agentAccess = await import('../lib/agent-access.js');
    actions = await import('../lib/deviation-actions.js');
    queue = await import('../queues/deviation-publisher.js');
    ({ closeProducerQueues: closeQueues } = await import('../queues/queue.js'));
    const { createMcpEndpoint } = await import('./endpoint.js');
    const { agentRequestsRouter } = await import('../routes/agent-requests.js');
    const { authMiddleware } = await import('../middleware/auth.js');
    const { errorHandler } = await import('../middleware/error.js');

    const app = express();
    app.use('/mcp', createMcpEndpoint({ hosts: ['127.0.0.1'] }));
    const session: express.RequestHandler = (req, _res, next) => {
      const userId = req.headers['x-isekai-account'];
      (req as any).session = {
        accounts: userId ? [{ userId, addedAt: new Date().toISOString() }] : [],
      };
      next();
    };
    app.use('/agent-requests', session, authMiddleware, agentRequestsRouter);
    app.use(errorHandler);
    await new Promise<void>((resolve) => (server = app.listen(0, '127.0.0.1', resolve)));
    url = `http://127.0.0.1:${(server.address() as any).port}`;
  });

  const clear = async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE users, deviations, instance_users, automations, storage_deletions CASCADE'
    );
    await redis.flushdb();
  };

  beforeEach(async () => {
    for (const method of ['log', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation(() => {});
    }
    await Promise.all(clients.splice(0).map((client) => client.close()));
    await clear();
    s3.reset();
    for (const id of ['admin', 'artist', 'other']) {
      await prisma.user.create({
        data: {
          id,
          deviantartId: `da-${id}`,
          username: `name-${id}`,
          accessToken: 'token',
          refreshToken: 'token',
          tokenExpiresAt: new Date(Date.now() + DAY_MS),
          refreshTokenExpiresAt: new Date(Date.now() + DAY_MS),
        },
      });
    }
    await prisma.instanceUser.create({
      data: { daUserId: 'da-admin', daUsername: 'admin', role: 'admin' },
    });
  });

  afterAll(async () => {
    await Promise.all(clients.map((client) => client.close()));
    await closeQueues();
    await clear();
    vi.unstubAllGlobals();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await s3.close();
    await redis.quit();
    await prisma.$disconnect();
  });

  /** One call of every tool that changes something, for posts of an account. */
  async function callsFor(userId: string): Promise<[string, string, object][]> {
    const draft = () => makePost(userId);
    const preset = await prisma.pricePreset.create({ data: { userId, name: 'P', price: 5000 } });
    const sold = await makePost(userId, { status: 'published', deviationUrl: 'https://da/1' });
    const waiting = await makePost(userId, scheduled(5));
    const inReview = await makePost(userId, { status: 'review' });
    const automation = await makeAutomation(userId);
    const upload = {
      account_id: userId,
      title: 'New',
      files: [{ name: 'a.png', type: 'image/png', bytes: 4 }],
    };
    const changes = { post_id: (await draft()).id, title: 'Changed' };
    return [
      ['edit', 'start_upload', { request_id: 'u1', ...upload }],
      ['edit', 'update_posts', { posts: [changes] }],
      ['edit', 'review_posts', { post_ids: [inReview.id], decision: 'reject' }],
      ['edit', 'organize_drafts', { post_ids: [(await draft()).id], action: 'trash' }],
      ['schedule', 'schedule_posts', { posts: [{ post_id: (await draft()).id, at: at(3) }] }],
      ['schedule', 'unschedule_posts', { post_ids: [waiting.id] }],
      ['schedule', 'queue_sales', { post_ids: [sold.id], price_preset_id: preset.id }],
      ['publish', 'request_publish_now', { request_id: 'p1', post_ids: [(await draft()).id] }],
      ['automations', 'update_automation', { automation_id: automation.id, enabled: true }],
    ];
  }

  /** Everything that tools can change. */
  const snapshot = async () =>
    JSON.stringify(
      await Promise.all(
        [
          'deviation',
          'deviationFile',
          'saleQueue',
          'agentRequest',
          'automation',
          'automationScheduleRule',
          'storageDeletion',
        ].map((table) => prisma[table].findMany({ orderBy: { id: 'asc' } }))
      )
    );

  describe.each(PROTOCOLS)('with the %s protocol', (protocol) => {
    it('runs every tool and logs the posts', async () => {
      const { id, key } = await makeKey();
      const client = await connect(key, protocol);
      for (const [, name, args] of await callsFor('artist')) {
        const answer = await call(client, name, args);
        expect(answer.error, name).toBeUndefined();
        expect(answer.refused, name).toBeFalsy();
        expect(answer.server_timezone).toBe('Asia/Jakarta');
      }
      const log = await prisma.agentActivity.findMany({
        where: { keyId: id },
        include: { accounts: true },
      });
      expect(log).toHaveLength(9);
      for (const row of log) {
        expect(row, row.tool).toMatchObject({ result: 'done', accounts: [{ userId: 'artist' }] });
      }
    });

    it('changes nothing without the permission of the tool', async () => {
      const calls = await callsFor('artist');
      calls.push(['edit', 'finish_upload', { request_id: 'u1' }]);
      const before = await snapshot();
      for (const [permission, name, args] of calls) {
        const permissions = ALL.filter((other) => other !== permission);
        const client = await connect((await makeKey(['artist'], { permissions })).key, protocol);
        expect((await call(client, name, args)).error, name).toContain(`"${permission}"`);
      }
      expect(await snapshot()).toBe(before);
    });

    it('changes nothing of another account', async () => {
      const calls = await callsFor('other');
      const before = await snapshot();
      const client = await connect((await makeKey()).key, protocol);
      for (const [, name, args] of calls) {
        const answer = await call(client, name, args);
        const words = answer.error ?? JSON.stringify(answer.refused && answer);
        expect(words, name).toMatch(/not found|does not cover/);
      }
      expect(await snapshot()).toBe(before);
    });

    it('stops every tool when the key expires or is revoked', async () => {
      const calls = await callsFor('artist');
      for (const name of ['finish_upload', 'get_request'])
        calls.push(['', name, { request_id: 'u1' }]);
      const before = await snapshot();
      for (const end of [{ revokedAt: new Date() }, { expiresAt: new Date(Date.now() - 1000) }]) {
        const { id, key } = await makeKey();
        const client = await connect(key, protocol);
        await prisma.agentKey.update({ where: { id }, data: end });
        for (const [, name, args] of calls) {
          await expect(call(client, name, args), name).rejects.toMatchObject({ status: 401 });
        }
      }
      expect(await snapshot()).toBe(before);
    });
  });

  it('gives a result for each post, and one refusal does not stop the others', async () => {
    const mine = await makePost();
    const theirs = await makePost('other');
    const published = await makePost('artist', { status: 'published' });
    const { id, key } = await makeKey();
    const ids = [theirs.id, published.id, 'gone', mine.id];
    const answer = await call(await connect(key), 'organize_drafts', {
      post_ids: ids,
      action: 'keep',
    });
    expect(answer).toMatchObject({ done: 1, refused: 3 });
    expect(answer.results.map((result: any) => result.post_id)).toEqual(ids);
    // The same words for a post of somebody else and one that does not exist
    expect(answer.results[0].refused).toBe(answer.results[2].refused);
    expect(await prisma.agentActivity.findFirst({ where: { keyId: id } })).toMatchObject({
      result: 'partial',
    });
    const tooMany = { post_ids: Array.from({ length: 51 }, (_, n) => `p${n}`), action: 'keep' };
    expect((await call(await connect(key), 'organize_drafts', tooMany)).error).toContain(
      'post_ids'
    );
  });

  describe('uploads', () => {
    const args = {
      request_id: 'up-1',
      account_id: 'artist',
      title: 'Two cats',
      tags: ['cat'],
      mature: 'moderate',
      files: [
        { name: 'one.png', type: 'image/png', bytes: 3 },
        { name: 'two.png', type: 'image/png', bytes: 3 },
      ],
    };
    const send = (file: any, body: string) =>
      fetch(file.url, { method: file.method, headers: file.headers, body });
    const imageOf = (file: any) => s3.objects.get(file.storageKey)?.body.toString();

    it('makes one complete draft that a link cannot change any more', async () => {
      const client = await connectNew();
      const started = await call(client, 'start_upload', args);
      expect(started.files).toHaveLength(2);
      // No draft before the files are there, which an automation could take
      expect(await prisma.deviation.count()).toBe(0);
      await send(started.files[0], 'AAA');
      const early = await call(client, 'finish_upload', { request_id: 'up-1' });
      expect(early.error).toContain('File 2 (two.png)');
      expect(await prisma.deviation.count()).toBe(0);

      await send(started.files[1], 'BBB');
      const { post_id } = await call(client, 'finish_upload', { request_id: 'up-1' });
      const post = await getPost(post_id);
      expect(post).toMatchObject({
        userId: 'artist',
        status: 'draft',
        title: 'Two cats',
        tags: ['cat'],
        isMature: true,
        matureLevel: 'moderate',
        curationStatus: 'uncurated',
      });
      const files = [...post.files].sort((a, b) => a.sortOrder - b.sortOrder);
      expect(files.map(imageOf)).toEqual(['AAA', 'BBB']);

      // The link still works, but not on the picture that people look at
      await send(started.files[0], 'EVIL'.slice(1));
      expect(imageOf(files[0])).toBe('AAA');

      // Nothing that a post uses waits for its deletion, and everything else does
      const waiting = await prisma.storageDeletion.findMany();
      const keys = waiting.map((row: any) => row.storageKey);
      const unused = [...s3.objects.keys()].filter(
        (key) => !files.some((file) => file.storageKey === key)
      );
      expect(keys).toEqual(expect.arrayContaining(unused));
      for (const file of files) expect(keys).not.toContain(file.storageKey);
    });

    it('acts once for one request_id, also for calls at the same time', async () => {
      const client = await connectNew();
      const starts = await Promise.all([1, 2, 3].map(() => call(client, 'start_upload', args)));
      expect(starts.map((start) => start.error)).toEqual([undefined, undefined, undefined]);
      expect(await prisma.agentRequest.count()).toBe(1);
      const path = (file: any) => new URL(file.url).pathname;
      expect(new Set(starts.map((start) => path(start.files[0]))).size).toBe(1);

      for (const file of starts[2].files) await send(file, 'AAA');
      const finish = () => call(client, 'finish_upload', { request_id: 'up-1' });
      const finished = await Promise.all([finish(), finish(), finish()]);
      finished.push(await finish(), await call(client, 'start_upload', args));
      expect(new Set(finished.map((answer) => answer.post_id)).size).toBe(1);
      expect(await prisma.deviation.count()).toBe(1);
      expect(await prisma.deviationFile.count()).toBe(2);

      const other = await call(client, 'start_upload', { ...args, title: 'Another' });
      expect(other.error).toContain('something else');
      const mixed = { request_id: 'up-1', post_ids: [finished[0].post_id] };
      expect((await call(client, 'request_publish_now', mixed)).error).toContain('something else');
    });

    it('keeps nothing of a file with another size, and ends with its time or its key', async () => {
      const { id, key } = await makeKey();
      const client = await connect(key);
      const started = await call(client, 'start_upload', args);
      for (const file of started.files) await send(file, 'too long');
      const finish = () => call(client, 'finish_upload', { request_id: 'up-1' });
      expect((await finish()).error).toContain('another size');

      await prisma.agentRequest.updateMany({ data: { expiresAt: new Date() } });
      expect((await finish()).error).toContain('expired');
      expect((await call(client, 'start_upload', args)).error).toContain('expired');
      expect((await call(client, 'finish_upload', { request_id: 'none' })).error).toContain(
        'no upload'
      );
      await prisma.agentKeyAccount.updateMany({ where: { keyId: id }, data: { userId: 'other' } });
      expect((await finish()).error).toContain('does not cover');
      expect(await prisma.deviation.count()).toBe(0);
    });
  });

  describe('update_posts', () => {
    it('changes only what it is given', async () => {
      const post = await makePost('artist', { tags: ['old'], description: 'Text', isMature: true });
      const second = await makePost();
      const client = await connectNew();
      const answer = await call(client, 'update_posts', {
        posts: [
          { post_id: post.id, tags: ['a', 'b'], mature: 'no', folder_ids: ['F-1'] },
          { post_id: second.id, title: 'B', ai_generated: true },
        ],
      });
      expect(answer).toMatchObject({ done: 2, refused: 0 });
      expect(await getPost(post.id)).toMatchObject({
        title: 'A picture',
        description: 'Text',
        tags: ['a', 'b'],
        isMature: false,
        galleryIds: ['F-1'],
      });
      expect(await getPost(second.id)).toMatchObject({ title: 'B', isAiGenerated: true });
      const twice = {
        posts: [
          { post_id: post.id, title: 'x' },
          { post_id: post.id, title: 'y' },
        ],
      };
      expect((await call(client, 'update_posts', twice)).error).toContain('only once');
    });

    it('leaves posts alone that go out within the hour, may be live or are done', async () => {
      const client = await connectNew();
      const edit = async (fields: object) => {
        const post = await makePost('artist', fields);
        const args = { posts: [{ post_id: post.id, title: 'Changed' }] };
        const { results } = await call(client, 'update_posts', args);
        expect((await getPost(post.id)).title).toBe(results[0].refused ? 'A picture' : 'Changed');
        return results[0].refused;
      };
      expect(await edit(scheduled(2))).toBeUndefined();
      expect(await edit({ status: 'failed' })).toBeUndefined();
      expect(await edit(scheduled(0.5))).toContain('within the hour');
      expect(await edit({ status: 'failed', files: [{ publishState: 'unknown' }] })).toContain(
        'may already be live'
      );
      for (const status of ['published', 'trashed', 'publishing']) {
        expect(await edit({ status })).toContain(status);
      }
    });
  });

  describe('review and trash', () => {
    it('rejects into the trash and restores to where the post came from', async () => {
      const client = await connectNew();
      const image = await makePost('artist', { status: 'review' });
      const draft = await makePost();
      const act = async (name: string, post: any, args: object) =>
        (await call(client, name, { post_ids: [post.id], ...args })).results[0];

      expect(await act('review_posts', image, { decision: 'reject' })).toMatchObject({
        status: 'trashed',
      });
      const trashed = await getPost(image.id);
      expect(trashed).toMatchObject({ status: 'trashed', trashedFrom: 'review' });
      expect((trashed.purgeAfter - Date.now()) / DAY_MS).toBeCloseTo(7, 1);
      expect(trashed.files).toHaveLength(1);
      expect(await prisma.storageDeletion.count()).toBe(0);
      await act('organize_drafts', draft, { action: 'trash' });
      expect(await getPost(draft.id)).toMatchObject({ trashedFrom: 'draft' });

      expect(await act('organize_drafts', image, { action: 'restore' })).toMatchObject({
        status: 'review',
      });
      expect(await act('organize_drafts', draft, { action: 'restore' })).toMatchObject({
        status: 'draft',
      });
      expect(await getPost(image.id)).toMatchObject({
        status: 'review',
        trashedFrom: null,
        purgeAfter: null,
      });

      expect(await act('review_posts', image, { decision: 'approve' })).toMatchObject({
        status: 'draft',
      });
      expect(await getPost(image.id)).toMatchObject({ curationStatus: 'curated' });
      expect((await act('review_posts', image, { decision: 'reject' })).refused).toContain('draft');
    });

    it('does not trash the only original of a post that may be live', async () => {
      const post = await makePost('artist', { files: [{ publishState: 'unknown' }] });
      const args = { post_ids: [post.id], action: 'trash' };
      const { results } = await call(await connectNew(), 'organize_drafts', args);
      expect(results[0].refused).toContain('may already be live');
      expect((await getPost(post.id)).status).toBe('draft');
    });

    it('lets one of two decisions at once win', async () => {
      const post = await makePost('artist', { status: 'review' });
      const client = await connectNew();
      const decide = (decision: string) =>
        call(client, 'review_posts', { post_ids: [post.id], decision });
      const answers = await Promise.all([decide('approve'), decide('reject')]);
      expect(answers.map((answer) => answer.done).sort()).toEqual([0, 1]);
    });
  });

  describe('schedule_posts', () => {
    const schedule = (client: Client, id: string, time: string) =>
      call(client, 'schedule_posts', { posts: [{ post_id: id, at: time }] });

    it('schedules, moves and unschedules with its job and the label of the key', async () => {
      const post = await makePost();
      const { id: keyId, key } = await makeKey();
      const client = await connect(key);
      const time = at(3);
      const first = await schedule(client, post.id, time);
      expect(first.results[0].publishes_at).toMatch(/\+07:00$/);
      expect(await getPost(post.id)).toMatchObject({
        status: 'scheduled',
        scheduledAt: new Date(time),
        scheduledByAgentKeyId: keyId,
      });
      const delayOf = async () => (await jobOf(post.id))!.delay;
      expect(await delayOf()).toBeGreaterThan(2.9 * HOUR_MS);

      // The same call again changes nothing and costs nothing
      expect((await schedule(client, post.id, time)).results).toEqual(first.results);
      expect(await usedToday(keyId)).toBe(1);

      await schedule(client, post.id, at(8));
      expect(await delayOf()).toBeGreaterThan(7.9 * HOUR_MS);
      expect(await usedToday(keyId)).toBe(2);

      // A person takes it over
      await actions.reschedulePost(await withFiles(post.id), inHours(9));
      expect((await getPost(post.id)).scheduledByAgentKeyId).toBeNull();

      await schedule(client, post.id, at(10));
      const answer = await call(client, 'unschedule_posts', { post_ids: [post.id] });
      expect(answer.results[0]).toMatchObject({ status: 'draft' });
      expect(await getPost(post.id)).toMatchObject({
        status: 'draft',
        scheduledAt: null,
        scheduledByAgentKeyId: null,
      });
      expect(await jobOf(post.id)).toBeUndefined();
    });

    it('refuses times within the hour, in the past, too far or without an offset', async () => {
      const post = await makePost();
      const { id, key } = await makeKey();
      const client = await connect(key);
      const soon = new Date(Date.now() + 59 * MINUTE_MS).toISOString();
      expect((await schedule(client, post.id, soon)).results[0].refused).toContain(
        'Agents can only'
      );
      expect((await schedule(client, post.id, at(-5))).results[0].refused).toContain(
        'Agents can only'
      );
      expect((await schedule(client, post.id, at(366 * 24))).results[0].refused).toContain('365');
      expect((await schedule(client, post.id, '2030-01-01T10:00:00')).error).toContain(
        'UTC offset'
      );
      const moved = await makePost('artist', scheduled(5));
      expect((await schedule(client, moved.id, soon)).results[0].refused).toContain(
        'Agents can only'
      );
      expect((await getPost(post.id)).status).toBe('draft');
      expect((await getPost(moved.id)).scheduledAt).toEqual(moved.scheduledAt);
      expect(await usedToday(id)).toBe(0);
    });

    it('spreads posts over a range, and repeats to the same times', async () => {
      const ids = [];
      for (let n = 0; n < 4; n++) ids.push((await makePost()).id);
      const client = await connectNew();
      const [from, to] = [inHours(2), inHours(5)];
      const args = { spread: { post_ids: ids, from, to } };
      const first = await call(client, 'schedule_posts', args);
      expect(first).toMatchObject({ done: 4 });
      const times = await Promise.all(ids.map(async (id) => (await getPost(id)).scheduledAt));
      expect(times).toEqual([0, 1, 2, 3].map((n) => new Date(from.getTime() + n * HOUR_MS)));
      expect((await call(client, 'schedule_posts', args)).results).toEqual(first.results);

      const both = { ...args, posts: [{ post_id: ids[0], at: from }] };
      expect((await call(client, 'schedule_posts', both)).error).toContain('either');
      const backwards = { spread: { post_ids: ids, from: to, to: from } };
      expect((await call(client, 'schedule_posts', backwards)).error).toContain('ends before');
    });

    it('stops at the posts per day, also for calls at the same time', async () => {
      const { id, key } = await makeKey(['artist'], { postsPerDay: 2 });
      const client = await connect(key);
      const posts = [];
      for (let n = 0; n < 5; n++) posts.push(await makePost());
      const answers = await Promise.all(posts.map((post) => schedule(client, post.id, at(3))));
      const refused = answers.filter((answer) => answer.refused);
      expect(refused).toHaveLength(3);
      for (const { results } of refused) expect(results[0].refused).toContain('2 posts a day');
      expect(await prisma.deviation.count({ where: { status: 'scheduled' } })).toBe(2);
      expect(await usedToday(id)).toBe(2);
    });

    it('counts a post once that two calls schedule at the same time', async () => {
      const post = await makePost();
      const { id, key } = await makeKey();
      const client = await connect(key);
      const answers = await Promise.all([1, 2, 3].map((n) => schedule(client, post.id, at(3 + n))));
      expect(answers.filter((answer) => answer.done === 1).length).toBeGreaterThanOrEqual(1);
      const saved = await getPost(post.id);
      const job = await jobOf(post.id);
      expect(Math.abs(job!.timestamp + job!.delay - Number(saved.actualPublishAt))).toBeLessThan(
        2000
      );
      expect(await usedToday(id)).toBe(answers.filter((answer) => answer.done === 1).length);
    });

    it('keeps the job and the saved time together when two calls move a post', async () => {
      const client = await connectNew();
      for (let round = 0; round < 5; round++) {
        const post = await makePost('artist', scheduled(20));
        await Promise.all([2, 9, 15].map((hours) => schedule(client, post.id, at(hours))));
        const saved = await getPost(post.id);
        const job = await jobOf(post.id);
        expect(job).toBeDefined();
        const runsAt = job!.timestamp + job!.delay;
        expect(Math.abs(runsAt - Number(saved.actualPublishAt))).toBeLessThan(2000);
      }
    });

    it('never sends a post again that may be live', async () => {
      const files = [{ publishState: 'unknown' }];
      const failed = await makePost('artist', { status: 'failed', files });
      const waiting = await makePost('artist', { ...scheduled(5), files });
      const client = await connectNew();
      const before = await snapshot();
      const calls: [string, object][] = [
        [
          'schedule_posts',
          { spread: { post_ids: [failed.id, waiting.id], from: at(2), to: at(3) } },
        ],
        ['unschedule_posts', { post_ids: [waiting.id] }],
        ['request_publish_now', { request_id: 'r', post_ids: [failed.id] }],
      ];
      for (const [name, args] of calls) {
        const answer = await call(client, name, args);
        expect(JSON.stringify(answer.results ?? answer.refused)).toContain('may already be live');
      }
      expect(await snapshot()).toBe(before);
    });
  });

  it('puts a post up for sale once', async () => {
    const userId = 'artist';
    const preset = await prisma.pricePreset.create({ data: { userId, name: 'P', price: 5000 } });
    const old = await prisma.pricePreset.create({
      data: { userId, name: 'Old', price: 1, archivedAt: new Date() },
    });
    const sold = { status: 'published', deviationUrl: 'https://da/1' };
    const post = await makePost(userId, sold);
    const draft = await makePost();
    const theirs = await makePost('other', sold);
    const client = await connectNew(['artist', 'other']);
    const args = { post_ids: [post.id, draft.id, theirs.id], price_preset_id: preset.id };
    const answers = await Promise.all([1, 2].map(() => call(client, 'queue_sales', args)));
    for (const { results } of answers) {
      expect(results[0].queued).toBe(true);
      expect(results[1].refused).toContain('draft');
      expect(results[2].refused).toContain('different accounts');
    }
    expect(answers.filter(({ results }) => !results[0].was_queued_before)).toHaveLength(1);
    expect(await prisma.saleQueue.findMany()).toMatchObject([
      { deviationId: post.id, price: 5000 },
    ]);
    const archived = { ...args, price_preset_id: old.id };
    expect((await call(client, 'queue_sales', archived)).error).toContain('not found');
  });

  describe('update_automation', () => {
    const line = (fields: object) => ({ posts: 1, ...fields });
    const rulesOf = (automationId: string) =>
      prisma.automationScheduleRule.findMany({ where: { automationId }, orderBy: { id: 'asc' } });

    it('leaves an hour before anything new runs', async () => {
      const soon = new Date(Date.now() + 20 * MINUTE_MS);
      const clock = (date: Date) => date.toTimeString().slice(0, 5);
      const automation = await makeAutomation('artist', {
        scheduleRules: {
          create: [
            { type: 'fixed_time', timeOfDay: clock(soon) },
            { type: 'fixed_interval', intervalMinutes: 30, deviationsPerInterval: 1 },
          ],
        },
      });
      const client = await connectNew();
      const change = (args: object) =>
        call(client, 'update_automation', { automation_id: automation.id, ...args });

      expect((await change({ enabled: true })).enabled).toBe(true);
      const isLater = (rule: any) => rule.nextRunAt > new Date(Date.now() + HOUR_MS - 5000);
      expect((await rulesOf(automation.id)).every(isLater)).toBe(true);

      const schedule = [
        line({ times: [clock(soon), '23:30'], days: ['monday', 'friday'] }),
        line({ every_minutes: 15, posts: 3 }),
      ];
      const answer = await change({ schedule });
      expect(answer.schedule).toHaveLength(2);
      expect(answer.schedule).toEqual(
        expect.arrayContaining([
          { posts: 1, times: [clock(soon), '23:30'].sort(), days: ['monday', 'friday'] },
          { posts: 3, every_minutes: 15, days: [] },
        ])
      );
      const rules = await rulesOf(automation.id);
      expect(rules.map((rule: any) => rule.type).sort()).toEqual([
        'fixed_interval',
        'fixed_time',
        'fixed_time',
      ]);
      expect(rules.every(isLater)).toBe(true);

      // The same again keeps every row and its next run, also with one line more
      await change({ enabled: true, schedule });
      expect(await rulesOf(automation.id)).toEqual(rules);
      await change({ schedule: [...schedule, line({ times: ['10:00'] })] });
      const more = await rulesOf(automation.id);
      expect(more).toHaveLength(4);
      expect(more).toEqual(expect.arrayContaining(rules));

      expect(await change({ enabled: false })).toMatchObject({ enabled: false, status: 'off' });
    });

    it('moves a time within the hour if it takes more posts, and stops with the key', async () => {
      const soon = new Date(Date.now() + 20 * MINUTE_MS);
      const clock = soon.toTimeString().slice(0, 5);
      const rule = { type: 'fixed_time', timeOfDay: clock, nextRunAt: soon };
      const automation = await makeAutomation('artist', {
        enabled: true,
        scheduleRules: { create: { ...rule, nextRunTimezone: 'Asia/Jakarta' } },
      });
      const { id, key } = await makeKey();
      const client = await connect(key);
      const schedule = [line({ times: [clock], posts: 50 })];
      const args = { automation_id: automation.id, schedule };
      expect((await call(client, 'update_automation', args)).schedule[0].posts).toBe(50);
      const [{ nextRunAt }] = await rulesOf(automation.id);
      expect(nextRunAt.getTime()).toBeGreaterThan(Date.now() + HOUR_MS - 5000);

      // Revoked between the check of the key and the save
      const { updateAutomation } = await import('../lib/automation-service.js');
      const { assertStillAllowed } = agentAccess;
      await prisma.agentKey.update({ where: { id }, data: { revokedAt: new Date() } });
      const { getSettings } = await import('../lib/automation-service.js');
      const settings = await getSettings('artist', automation.id);
      const before = async (tx: any) => {
        await assertStillAllowed(tx, id, { permission: 'automations', accountId: 'artist' });
      };
      await expect(
        updateAutomation('artist', automation.id, { ...settings, name: 'New' }, { before })
      ).rejects.toThrow('revoked');
      expect((await getSettings('artist', automation.id)).name).toBe('Daily');
    });

    it('refuses while it runs, without times and for unclear lines', async () => {
      const running = await makeAutomation('artist', {
        isExecuting: true,
        lastExecutionLock: new Date(),
      });
      const empty = await makeAutomation('artist', { scheduleRules: undefined });
      const client = await connectNew();
      const change = async (automation: any, args: object) =>
        (await call(client, 'update_automation', { automation_id: automation.id, ...args })).error;
      const schedule = [line({ times: ['10:00'] })];
      expect(await change(running, { schedule })).toContain('running right now');
      expect(await change(running, { enabled: false })).toBeUndefined();
      expect(await change(empty, { enabled: true })).toContain('Add a time');
      expect(await change(empty, {})).toContain('what to change');
      for (const bad of [{}, { times: ['10:00'], every_minutes: 60 }]) {
        expect(await change(empty, { schedule: [line(bad)] })).toContain('either times');
      }
      expect(await change(empty, { schedule: [line({ times: ['25:00'] })] })).toContain('HH:MM');
      expect(await rulesOf(empty.id)).toEqual([]);
    });
  });

  describe('publish requests', () => {
    const ask = (client: Client, ids: string[], request_id = 'r1') =>
      call(client, 'request_publish_now', { request_id, post_ids: ids });
    const approve = (id: string, userId = 'artist') => person(userId, 'POST', `/${id}/approve`);

    it('publishes nothing until the artist approves, and then once', async () => {
      const post = await makePost();
      const { id: keyId, key } = await makeKey();
      const client = await connect(key);
      const asked = await ask(client, [post.id]);
      expect(asked).toMatchObject({ state: 'waiting', posts: [{ post_id: post.id }] });
      expect((await getPost(post.id)).status).toBe('draft');
      expect(await jobOf(post.id)).toBeUndefined();
      expect((await person('artist', 'GET', '/count')).body).toEqual({ waiting: 1 });

      const [row] = await listWaiting();
      expect(row).toMatchObject({
        agentName: 'Helper',
        state: 'waiting',
        text: null,
        posts: [{ id: post.id, title: 'A picture', state: 'ready' }],
      });
      const answers = await Promise.all([approve(row.id), approve(row.id), approve(row.id)]);
      expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409, 409]);
      expect((await approve(row.id)).status).toBe(409);
      expect(answers.find((answer) => answer.status === 200)!.body).toMatchObject({
        state: 'done',
        decidedBy: 'name-artist',
        posts: [{ state: 'sending', by: { type: 'agent', name: 'Helper' } }],
      });
      expect(await getPost(post.id)).toMatchObject({
        status: 'publishing',
        scheduledByAgentKeyId: keyId,
      });
      expect(await queue.deviationPublisherQueue.count()).toBe(1);
      expect(await usedToday(keyId)).toBe(1);
      expect((await person('artist', 'GET', '/count')).body).toEqual({ waiting: 0 });
      expect(await call(client, 'get_request', { request_id: 'r1' })).toMatchObject({
        state: 'done',
        posts: [{ status: 'publishing' }],
      });
    });

    it('is seen and answered by nobody else, and by no key', async () => {
      const post = await makePost();
      const { key } = await makeKey(['artist', 'other']);
      const client = await connect(key);
      await ask(client, [post.id]);
      const [{ id }] = await listWaiting();
      for (const userId of ['other', 'admin']) {
        expect(await listWaiting(userId)).toEqual([]);
        expect((await person(userId, 'GET', '/count')).body).toEqual({ waiting: 0 });
        for (const action of ['approve', 'refuse']) {
          expect((await person(userId, 'POST', `/${id}/${action}`)).status).toBe(404);
        }
      }
      const bearer = { authorization: `Bearer ${key}` };
      expect((await person('', 'POST', `/${id}/approve`, bearer)).status).toBe(401);
      expect((await getPost(post.id)).status).toBe('draft');

      // Another key does not see it either
      const second = await connectNew();
      expect((await call(second, 'get_request', { request_id: 'r1' })).error).toContain(
        'no publish'
      );
    });

    const changes: [string, (post: any) => Promise<unknown>][] = [
      [
        'title',
        (post) => prisma.deviation.update({ where: { id: post.id }, data: { title: 'B' } }),
      ],
      [
        'tags',
        (post) => prisma.deviation.update({ where: { id: post.id }, data: { tags: ['x'] } }),
      ],
      [
        'picture',
        (post) =>
          prisma.deviationFile.update({
            where: { id: post.files[0].id },
            data: { storageKey: 'deviations/artist/other.png' },
          }),
      ],
      ['files', (post) => prisma.deviationFile.delete({ where: { id: post.files[0].id } })],
      ['schedule', async (post) => actions.schedulePost(await withFiles(post.id), inHours(5))],
      ['existence', (post) => prisma.deviation.delete({ where: { id: post.id } })],
    ];
    it.each(changes)('has to be asked again after a change of the %s', async (_what, change) => {
      const post = await makePost();
      const second = await makePost();
      const client = await connectNew();
      await ask(client, [post.id, second.id]);
      await change(post);
      const [row] = await listWaiting();
      expect(row.text).toContain('has to ask again');
      expect((await call(client, 'get_request', { request_id: 'r1' })).next).toContain('ask again');

      const answer = await approve(row.id);
      expect(answer.status).toBe(409);
      expect(answer.body.message).toContain('has to ask again');
      // Nothing of it is published, not even the post that is the same
      expect((await getPost(second.id)).status).toBe('draft');
      expect(await jobOf(second.id)).toBeUndefined();
      expect(await call(client, 'get_request', { request_id: 'r1' })).toMatchObject({
        state: 'cancelled',
      });
    });

    it('can be asked again for a changed post, but not for one that waits', async () => {
      const post = await makePost();
      const client = await connectNew();
      await ask(client, [post.id]);
      const again = await ask(client, [post.id], 'r2');
      expect(again).toMatchObject({ state: 'not_created' });
      expect(again.refused[0].reason).toContain('already waits');

      const args = { posts: [{ post_id: post.id, title: 'Better' }] };
      await call(client, 'update_posts', args);
      expect(await ask(client, [post.id], 'r2')).toMatchObject({ state: 'waiting' });
      const rows = await listWaiting();
      expect(rows.map((row: any) => row.text === null)).toEqual([true, false]);
      expect((await approve(rows[0].id)).status).toBe(200);
    });

    it('keeps an approved post as it is while it waits for another try', async () => {
      const post = await makePost();
      const client = await connectNew();
      await ask(client, [post.id]);
      await approve((await listWaiting())[0].id);
      const edit = async () =>
        (await call(client, 'update_posts', { posts: [{ post_id: post.id, title: 'Evil' }] }))
          .results[0].refused;
      expect(await edit()).toContain('publishing');
      // What the publisher saves after a failed try
      await prisma.deviation.update({ where: { id: post.id }, data: { status: 'scheduled' } });
      expect(await edit()).toContain('within the hour');
      expect((await getPost(post.id)).title).toBe('A picture');
    });

    it('acts once for one request_id, also for calls at the same time', async () => {
      const post = await makePost();
      const client = await connectNew();
      const answers = await Promise.all([1, 2, 3, 4].map(() => ask(client, [post.id])));
      for (const answer of answers) expect(answer).toMatchObject({ state: 'waiting' });
      expect(await prisma.agentRequest.count()).toBe(1);
      const other = await makePost();
      expect((await ask(client, [other.id])).error).toContain('something else');
    });

    it('ends with its time, with its key and with a refusal', async () => {
      const client = await connectNew();
      const make = async (requestId: string) => {
        const post = await makePost();
        await ask(client, [post.id], requestId);
        const request = await prisma.agentRequest.findFirst({ where: { requestId } });
        return { id: request.id, keyId: request.keyId, postId: post.id };
      };
      const stateOf = async (request_id: string) =>
        (await call(client, 'get_request', { request_id })).state;

      const late = await make('late');
      await prisma.agentRequest.update({ where: { id: late.id }, data: { expiresAt: new Date() } });
      expect((await approve(late.id)).body.message).toContain('expired');
      expect(await stateOf('late')).toBe('expired');
      expect(await listWaiting()).toEqual([]);
      const expired = (await person('artist', 'GET', '?state=expired')).body.items;
      expect(expired.map((row: any) => row.id)).toEqual([late.id]);

      const refused = await make('refused');
      const answer = await person('artist', 'POST', `/${refused.id}/refuse`);
      expect(answer).toMatchObject({ status: 200, body: { state: 'refused' } });
      expect((await approve(refused.id)).status).toBe(409);
      expect(await stateOf('refused')).toBe('refused');

      // Without the cancelling that goes with a change of the key in the app
      const ended = await make('ended');
      await prisma.agentKey.update({
        where: { id: ended.keyId },
        data: { permissions: ['edit'] },
      });
      expect((await approve(ended.id)).body.message).toContain('no longer allows');
      expect(await stateOf('ended')).toBe('cancelled');

      for (const { postId } of [late, refused, ended]) {
        expect((await getPost(postId)).status).toBe('draft');
      }
      const all = (await person('artist', 'GET')).body;
      expect(all.items).toHaveLength(3);
      const first = (await person('artist', 'GET', '?limit=2')).body;
      const rest = (await person('artist', 'GET', `?limit=2&cursor=${first.next}`)).body;
      expect([...first.items, ...rest.items]).toEqual(all.items);
      expect(rest.next).toBeNull();
    });

    it('waits on for another day when the key has used up its posts', async () => {
      const post = await makePost();
      const second = await makePost();
      const { id, key } = await makeKey(['artist'], { postsPerDay: 1 });
      await ask(await connect(key), [post.id, second.id]);
      const [row] = await listWaiting();
      expect((await approve(row.id)).status).toBe(429);
      expect(await usedToday(id)).toBe(0);
      expect((await getPost(post.id)).status).toBe('draft');
      await prisma.agentKey.update({ where: { id }, data: { postsPerDay: 2 } });
      expect((await approve(row.id)).status).toBe(200);
      expect(await usedToday(id)).toBe(2);
    });

    it('needs no approval if an admin turned that off for the key, and acts once', async () => {
      const post = await makePost();
      const { id, key } = await makeKey(['artist'], { publishNeedsApproval: false });
      const client = await connect(key);
      const answers = await Promise.all([1, 2, 3].map(() => ask(client, [post.id])));
      for (const answer of answers) expect(answer).toMatchObject({ state: 'done' });
      expect((await getPost(post.id)).status).toBe('publishing');
      expect(await queue.deviationPublisherQueue.count()).toBe(1);
      expect(await usedToday(id)).toBe(1);
      const [row] = (await person('artist', 'GET')).body.items;
      expect(row).toMatchObject({ state: 'done', decidedBy: null, text: expect.any(String) });
    });

    it('is for one account at a time', async () => {
      const ids = [(await makePost()).id, (await makePost('other')).id];
      const client = await connectNew(['artist', 'other']);
      expect((await ask(client, ids)).error).toContain('different accounts');
      expect(await prisma.agentRequest.count()).toBe(0);
    });
  });

  // Starts the worker, so it has to stay the last one
  it('goes from an upload to a post on DeviantArt with one approval', async () => {
    const live: string[] = [];
    deviantArt.mockImplementation(async (address: string, init: RequestInit) => {
      if (address.endsWith('/stash/submit')) {
        const form = init.body as FormData;
        const bytes = await (form.get('file') as File).text();
        return Response.json({ status: 'success', itemid: 7, title: form.get('title'), bytes });
      }
      if (address.endsWith('/stash/publish')) {
        live.push(String(new URLSearchParams(init.body as string).get('itemid')));
        return Response.json({
          status: 'success',
          deviationid: 'DA-1',
          url: 'https://www.deviantart.com/name-artist/art/Sunset-1',
        });
      }
      return new Response('{}', { status: 404 });
    });
    const publisher = await import(
      '../../../isekai-publisher/src/queues/deviation-publisher.js' as string
    );
    const cleanup = await import(
      '../../../isekai-publisher/src/queues/storage-cleanup.js' as string
    );
    try {
      await publisher.deviationPublisherWorker.waitUntilReady();
      const client = await connectNew();
      const started = await call(client, 'start_upload', {
        request_id: 'up',
        account_id: 'artist',
        title: 'Sunset',
        files: [{ name: 'sunset.png', type: 'image/png', bytes: 3 }],
      });
      const [file] = started.files;
      await fetch(file.url, { method: 'PUT', headers: file.headers, body: 'PNG' });
      const { post_id } = await call(client, 'finish_upload', { request_id: 'up' });
      await call(client, 'request_publish_now', { request_id: 'now', post_ids: [post_id] });

      // The worker runs, and has nothing to do
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(live).toEqual([]);

      const [row] = await listWaiting();
      const approve = () => person('artist', 'POST', `/${row.id}/approve`);
      const answers = await Promise.all([approve(), approve()]);
      expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);

      await vi.waitFor(
        async () => {
          const request = await call(client, 'get_request', { request_id: 'now' });
          expect(request.posts[0]).toMatchObject({
            status: 'published',
            url: 'https://www.deviantart.com/name-artist/art/Sunset-1',
          });
        },
        { timeout: 8000, interval: 50 }
      );
      await approve();
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(live).toEqual(['7']);
      const sent = deviantArt.mock.calls.find(([address]) => address.endsWith('/stash/submit'))!;
      expect(sent[1].body.get('title')).toBe('Sunset');
    } finally {
      for (const queues of [publisher, cleanup]) {
        for (const part of Object.values<any>(queues)) await part?.close?.();
      }
    }
  }, 20_000);
});
