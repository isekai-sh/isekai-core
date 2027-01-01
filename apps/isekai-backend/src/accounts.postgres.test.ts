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
 * What belongs to one account is never seen or changed by another, also if both are signed in in
 * the same browser: every route of the whole API, on a real Postgres and Redis. Then removing a
 * member and signing out during a login, with both kinds of session store.
 *
 * Needs an empty, migrated database and an empty Redis, and clears both:
 *   INTEGRATION_DATABASE_URL=postgresql://... INTEGRATION_REDIS_URL=redis://... \
 *     pnpm --filter isekai-backend exec vitest run accounts.postgres
 */
import { createHash } from 'node:crypto';
import type { Server } from 'node:http';
import { inspect } from 'node:util';
import type { Express } from 'express';
import type { Store } from 'express-session';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startFakeS3 } from '../../../packages/shared/src/test-helpers/fake-s3.js';
import {
  Browser,
  fakeDeviantArt,
  listen,
  routesOf,
  type AppRoute,
} from './test-helpers/browser.js';

const isConfigured = vi.hoisted(() => {
  const { INTEGRATION_DATABASE_URL, INTEGRATION_REDIS_URL } = process.env;
  if (!INTEGRATION_DATABASE_URL || !INTEGRATION_REDIS_URL) return false;
  Object.assign(process.env, {
    DATABASE_URL: INTEGRATION_DATABASE_URL,
    REDIS_URL: INTEGRATION_REDIS_URL,
    DEVIANTART_CLIENT_ID: 'test',
    DEVIANTART_CLIENT_SECRET: 'test',
    DEVIANTART_REDIRECT_URI: 'http://localhost:4000/api/auth/deviantart/callback',
    SESSION_SECRET: 'test',
    FRONTEND_URL: 'http://localhost:3000',
    TZ: 'Asia/Jakarta',
    DISABLE_RATE_LIMIT: 'true',
    RATE_LIMITER_BASE_DELAY_MS: '1',
    METRICS_ENABLED: 'false',
  });
  return true;
});

const DAY = 24 * 60 * 60_000;
/** The session of a browser */
const idOf = ({ cookie }: Browser) => /s:([^.]+)/.exec(decodeURIComponent(cookie))![1];
const SECRET = 'secret-of-kenji';
/** When everything of kenji was last changed, for the routes that compare it */
const VERSION = new Date(Date.now() - DAY).toISOString();
const inDays = (days: number) => new Date(Date.now() + days * DAY);

/** A fixed id, because many routes want a UUID. */
const uuid = (name: string) => {
  const hash = createHash('sha256').update(name).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
};
const KENJI = {
  account: uuid('kenji'),
  review: uuid('review'),
  ready: uuid('ready'),
  scheduled: uuid('scheduled'),
  failed: uuid('failed'),
  published: uuid('published'),
  trash: uuid('trash'),
  file: uuid('file-ready'),
  automation: uuid('automation'),
  rule: uuid('rule'),
  log: uuid('log'),
  preset: uuid('preset'),
  sale: uuid('sale'),
  subscription: uuid('subscription'),
  connection: uuid('connection'),
  recipe: uuid('recipe'),
  run: uuid('run'),
  template: uuid('template'),
  apiKey: uuid('api-key'),
  agentKey: uuid('agent-key'),
  request: uuid('request'),
  folder: uuid('folder'),
  member: uuid('member'),
  /** Of mira, and allowed to act for kenji */
  adminKey: uuid('admin-key'),
};
const POSTS = [
  KENJI.review,
  KENJI.ready,
  KENJI.scheduled,
  KENJI.failed,
  KENJI.published,
  KENJI.trash,
];

/** Names everything of kenji that a route could ask for. Routes ignore what they do not know. */
const BODY = {
  // Posts
  ids: POSTS,
  deviationIds: POSTS,
  deviationId: KENJI.ready,
  postIds: [KENJI.published],
  fileIds: [KENJI.file],
  fileId: KENJI.file,
  deviationids: POSTS,
  items: POSTS.map((id) => ({
    id,
    at: inDays(2).toISOString(),
    state: 'review',
    lookedAt: false,
    tags: ['taken'],
    folderIds: [],
    description: 'taken',
  })),
  addTags: ['taken'],
  scheduledAt: inDays(2).toISOString(),
  title: 'taken',
  tags: ['taken'],
  description: 'taken',
  url: 'https://www.deviantart.com/kenji/art/Taken-1',
  version: VERSION,
  filename: 'a.png',
  originalFilename: 'a.png',
  contentType: 'image/png',
  mimeType: 'image/png',
  fileSize: 4,
  storageKey: 'deviations/kenji/ready.png',
  // Automations, sales and subscribers
  automationIds: [KENJI.automation],
  name: 'taken',
  on: true,
  enabled: true,
  posts: 1,
  schedule: [{ posts: 1, times: ['10:30'], days: [] }],
  audience: { type: 'everyone' },
  takes: 'oldest',
  lateByUpTo: 0,
  privateOnly: false,
  savedPriceId: KENJI.preset,
  fillIn: {},
  always: {},
  autoAddToSaleQueue: true,
  saleQueuePresetId: KENJI.preset,
  pricePresetId: KENJI.preset,
  price: 500,
  priceCents: 500,
  status: 'completed',
  clientId: 'helper',
  errorMessage: 'taken',
  targetTierName: 'Tall',
  quantity: 5,
  dryRun: false,
  // Folders, saved texts, generators and keys
  folder: 'taken',
  folderid: KENJI.folder,
  folderids: [KENJI.folder],
  target_folderid: KENJI.folder,
  parentid: KENJI.folder,
  type: 'tag',
  content: { tags: ['taken'] },
  connectionId: KENJI.connection,
  baseUrl: 'http://127.0.0.1:1',
  workflow: { '1': { class_type: 'IsekaiUpload', inputs: {} } },
  accountId: KENJI.account,
  until: null,
};
/** Where the one above does not fit */
const BODIES: Record<string, object> = {
  'PATCH /api/admin/team/:id': { role: 'admin' },
  'POST /api/agent-keys': { name: 'taken', accountIds: [KENJI.account] },
  'PATCH /api/agent-keys/:id': { accountIds: [KENJI.account] },
  'PUT /api/generation/connections/:id': { name: 'taken', baseUrl: 'http://127.0.0.1:1' },
  'POST /api/posts': { title: 'taken', destination: 'ready', uploadId: uuid('upload') },
  'PATCH /api/posts/:id': { title: 'taken', version: VERSION },
  'POST /api/posts/schedule': { items: POSTS.map((id) => ({ id, at: BODY.scheduledAt })) },
  'POST /api/posts/remove': { ids: POSTS },
  'POST /api/posts/keep': { ids: POSTS, addTags: ['taken'] },
  'POST /api/sales': { postIds: [KENJI.published], priceCents: 500 },
  'PATCH /api/sales/:id': { priceCents: 500 },
  'POST /api/automations/:id/state': { on: false },
  'POST /api/automations/:id/run': { posts: 1 },
  'PUT /api/pause': { until: null },
  'POST /api/subscription-queue/:id/complete': {
    clientId: 'helper',
    result: { selectedTierNames: [SECRET] },
  },
  'POST /api/cache/invalidate': { pattern: 'isekai:v1:browse:*' },
};
/** What a route without a body needs to be asked */
const QUERIES: Record<string, string> = {
  'GET /api/posts/times': `from=${inDays(0).toISOString()}&to=${inDays(3).toISOString()}`,
  'GET /api/sale-queue/next': 'clientId=helper',
  'GET /api/subscription-queue/next': 'clientId=helper',
  'GET /api/browse/tags/search': 'tag_name=taken',
};
/** Public lists of DeviantArt, the same for everyone. The second account gets them from the cache. */
const SHARED = new Set([
  'GET /api/deviantart/categories',
  'GET /api/browse/tags/search',
  'GET /api/browse/morelikethis/:deviationId',
  'GET /api/browse/topics/list',
  'GET /api/browse/toptopics',
  'GET /api/browse/trendingtags',
]);
/** Counts and times, which do not name what they are about */
const ANSWERS_DIFFER = new Set([
  'GET /api/posts/counts',
  'GET /api/posts/times',
  'GET /api/pause',
  'GET /api/connections',
  'GET /api/agent-requests/count',
  'POST /api/automations/preview',
]);
/** Setups that return the body */
const BODIES_OF_SETUPS = new Set(['POST /api/uploads/complete', 'PUT /api/automations/:id']);
const ADDRESSES: Record<string, string> = {
  'GET /api/browse/:mode': '/api/browse/user-gallery?username=kenji',
};

describe.skipIf(!isConfigured)('accounts', () => {
  let prisma: any;
  let redis: Redis;
  let s3: Awaited<ReturnType<typeof startFakeS3>>;
  let createSessionStore: () => Promise<Store>;
  let closeSessionStore: (store: Store) => Promise<void>;
  let closeAll: () => Promise<unknown>;
  let createApp: (options: { sessionStore: Store }) => Express;
  let deviantArt: ReturnType<typeof fakeDeviantArt>;
  const logged: string[] = [];
  /** The tokens that DeviantArt was called with */
  const tokens: string[] = [];
  const open: { server: Server; store: Store }[] = [];

  beforeAll(async () => {
    for (const method of ['error', 'warn', 'log', 'info'] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void logged.push(inspect(args)));
    }
    s3 = await startFakeS3();
    Object.assign(process.env, s3.env);
    deviantArt = fakeDeviantArt();
    const answerOfLogin = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const isLogin = /oauth2\/token|whoami/.test(url.pathname);
      if (url.hostname !== 'www.deviantart.com' || isLogin) {
        return answerOfLogin(input as string, init);
      }
      tokens.push(new Headers(init?.headers).get('authorization') ?? '' + url.searchParams);
      return Response.json({ results: [], folders: [], has_more: false });
    });
    ({ prisma } = await import('./db/index.js'));
    ({ createSessionStore, closeSessionStore } = await import('./lib/session-store.js'));
    ({ createApp } = await import('./app.js'));
    const { closeProducerQueues } = await import('./queues/queue.js');
    const { RedisClientManager } = await import('./lib/redis-client.js');
    closeAll = async () => {
      await closeProducerQueues();
      await RedisClientManager.close();
    };
    redis = new Redis(process.env.INTEGRATION_REDIS_URL!);
  });

  afterAll(async () => {
    await clear();
    await prisma.$executeRawUnsafe('DROP TABLE IF EXISTS "session"');
    for (const { server, store } of open) {
      server.closeAllConnections();
      server.close();
      // The one in Redis shares the connection that closeAll ends
      if (store.constructor.name !== 'RedisStore') await closeSessionStore(store);
    }
    await closeAll();
    await redis.quit();
    await s3.close();
    await prisma.$disconnect();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function start(choice: 'redis' | 'postgres') {
    process.env.SESSION_STORE = choice;
    const store = await createSessionStore();
    const app = createApp({ sessionStore: store });
    const { server, base } = await listen(app);
    open.push({ server, store });
    return { store, app, base };
  }

  async function clear() {
    const empty = () =>
      prisma.$executeRawUnsafe(
        'TRUNCATE users, deviations, instance_users, storage_deletions, automations CASCADE'
      );
    // It locks every table, and a request that was answered may still be writing in the background.
    // Postgres then stops one of the two.
    await vi.waitFor(empty, { timeout: 10_000, interval: 100 });
    await redis.flushdb();
  }

  async function addAccount(username: string, role: 'admin' | 'member' = 'member') {
    await prisma.user.create({
      data: {
        id: uuid(username),
        deviantartId: `da-${username}`,
        username,
        accessToken: `token-${username}`,
        refreshToken: `refresh-${username}`,
        tokenExpiresAt: inDays(1),
        refreshTokenExpiresAt: inDays(90),
      },
    });
    await prisma.instanceUser.create({
      data: {
        id: username === 'kenji' ? KENJI.member : uuid(`member-${username}`),
        daUserId: `da-${username}`,
        daUsername: username,
        role,
      },
    });
  }

  /** One of everything, with the secret in every text. */
  async function fillKenji() {
    const own = { userId: KENJI.account };
    const text = { name: SECRET, description: SECRET };
    await prisma.pricePreset.create({
      data: { id: KENJI.preset, ...own, ...text, price: 500 },
    });
    await prisma.automation.create({
      data: {
        id: KENJI.automation,
        ...own,
        ...text,
        draftSelectionMethod: 'fifo',
        enabled: true,
        updatedAt: VERSION,
        saleQueuePresetId: KENJI.preset,
        scheduleRules: {
          create: { id: KENJI.rule, type: 'fixed_time', timeOfDay: '10:30' },
        },
        defaultValues: { create: { fieldName: 'description', value: SECRET } },
        executionLogs: { create: { id: KENJI.log, errorMessage: SECRET } },
      },
    });
    const post = (id: string, status: string, fields: object = {}) => {
      const key = `deviations/kenji/${id}.png`;
      s3.put(key);
      return prisma.deviation.create({
        data: {
          id,
          ...own,
          status,
          updatedAt: VERSION,
          title: SECRET,
          description: SECRET,
          tags: [SECRET],
          ...fields,
          files: {
            create: {
              id: id === KENJI.ready ? KENJI.file : uuid(`file-${id}`),
              originalFilename: `${SECRET}.png`,
              storageKey: key,
              storageUrl: `http://127.0.0.1:1/${key}`,
              mimeType: 'image/png',
              fileSize: 4,
              sortOrder: 0,
            },
          },
        },
      });
    };
    await post(KENJI.review, 'review');
    await post(KENJI.ready, 'draft', { ingestSource: 'manual', curationStatus: 'uncurated' });
    await post(KENJI.scheduled, 'scheduled', {
      scheduledAt: inDays(1),
      actualPublishAt: inDays(1),
      automationId: KENJI.automation,
      automationRunId: KENJI.log,
    });
    await post(KENJI.failed, 'failed', { failedAt: new Date(), errorMessage: SECRET });
    await post(KENJI.published, 'published', { publishedAt: new Date() });
    await post(KENJI.trash, 'trashed', {
      trashedFrom: 'draft',
      discardedAt: new Date(),
      purgeAfter: inDays(7),
    });
    await prisma.saleQueue.create({
      data: {
        id: KENJI.sale,
        ...own,
        deviationId: KENJI.published,
        pricePresetId: KENJI.preset,
        price: 500,
      },
    });
    await prisma.subscriptionQueue.create({
      data: {
        id: KENJI.subscription,
        ...own,
        deviationId: KENJI.ready,
        automationId: KENJI.automation,
        targetTierName: SECRET,
        targetTierNames: [SECRET],
        idempotencyKey: SECRET,
      },
    });
    await prisma.comfyConnection.create({
      data: { id: KENJI.connection, ...own, name: SECRET, baseUrl: 'http://127.0.0.1:1' },
    });
    await prisma.generationRecipe.create({
      data: {
        id: KENJI.recipe,
        ...own,
        ...text,
        connectionId: KENJI.connection,
        workflow: { note: SECRET },
        workflowHash: 'h',
      },
    });
    await prisma.generationWorkflow.create({
      data: { ...own, workflowHash: 'h', workflow: { note: SECRET } },
    });
    await prisma.generationRun.create({
      data: {
        id: KENJI.run,
        ...own,
        recipeId: KENJI.recipe,
        outputKey: SECRET,
        trigger: 'manual',
        status: 'failed',
        errorMessage: SECRET,
        workflowHash: 'h',
        workflowVersion: 1,
        outputPolicy: 'manual_review',
      },
    });
    await prisma.galleryCache.create({ data: { ...own, folderId: KENJI.folder, name: SECRET } });
    await prisma.template.create({
      data: { id: KENJI.template, ...own, type: 'tag', name: SECRET, content: { tags: [SECRET] } },
    });
    await prisma.apiKey.create({
      data: { id: KENJI.apiKey, ...own, name: SECRET, keyHash: SECRET, keyPrefix: 'isk_' },
    });
    await prisma.agentKey.create({
      data: {
        id: KENJI.agentKey,
        ...own,
        name: SECRET,
        keyHash: SECRET,
        keyPrefix: 'isa_',
        expiresAt: inDays(1),
        accounts: { create: own },
        activity: { create: { tool: SECRET, accounts: { create: own } } },
        requests: {
          create: {
            id: KENJI.request,
            ...own,
            requestId: SECRET,
            kind: 'publish_now',
            postIds: [KENJI.ready],
            expiresAt: inDays(1),
          },
        },
      },
    });
  }

  const isWaitingForHelper = {
    status: 'processing',
    processingBy: 'helper',
    lockedAt: new Date(),
  };
  const sale = (data: object) => () => prisma.saleQueue.updateMany({ data });
  const subscription = (data: object) => () => prisma.subscriptionQueue.updateMany({ data });
  const readyFile = (data: object) => () =>
    prisma.deviationFile.update({ where: { id: KENJI.file }, data });
  const mayBeForSale = async () => {
    await prisma.saleQueue.deleteMany();
    await prisma.deviation.update({
      where: { id: KENJI.published },
      data: { deviationUrl: 'https://www.deviantart.com/kenji/art/Own-1' },
    });
  };
  const isPaused = (postingPausedUntil: Date | null) => () =>
    prisma.user.update({
      where: { id: KENJI.account },
      data: { postingPausedAt: inDays(-1), postingPausedUntil },
    });
  const coveredByAdmin = () =>
    prisma.agentKey.create({
      data: {
        id: KENJI.adminKey,
        userId: uuid('mira'),
        name: SECRET,
        keyHash: `${SECRET} of mira`,
        keyPrefix: 'isa_',
        expiresAt: inDays(1),
        accounts: { create: { userId: KENJI.account } },
      },
    });
  /** What has to be true before a route does anything for kenji. May return the body for it. */
  const SETUPS: Record<string, (browser: Browser) => Promise<unknown>> = {
    'PUT /api/automations/:id': async (browser) => {
      const { body } = await browser.get(`/api/automations/${KENJI.automation}`, KENJI.account);
      return { ...BODY, version: body.version };
    },
    'POST /api/posts/:id/retry-subscriber': subscription({ status: 'failed' }),
    'GET /api/pause': isPaused(null),
    'DELETE /api/pause': isPaused(null),
    'POST /api/sales': mayBeForSale,
    'POST /api/sale-queue': mayBeForSale,
    'POST /api/sales/retry-failed': sale({ status: 'failed' }),
    'POST /api/sales/:id/retry': sale({ status: 'failed' }),
    'POST /api/sale-queue/:id/heartbeat': sale(isWaitingForHelper),
    'POST /api/sale-queue/:id/complete': sale(isWaitingForHelper),
    'POST /api/sale-queue/:id/fail': sale(isWaitingForHelper),
    'POST /api/sale-queue/cleanup': sale(isWaitingForHelper),
    'GET /api/subscription-queue/next': () =>
      prisma.deviation.update({ where: { id: KENJI.ready }, data: { stashItemId: '1' } }),
    'POST /api/subscription-queue/:id/heartbeat': subscription(isWaitingForHelper),
    'POST /api/subscription-queue/:id/complete': subscription(isWaitingForHelper),
    'POST /api/subscription-queue/:id/fail': subscription(isWaitingForHelper),
    'GET /api/connections': () =>
      prisma.user.update({ where: { id: KENJI.account }, data: { helperLastSeenAt: new Date() } }),
    'GET /api/agent-requests': () =>
      prisma.agentRequest.updateMany({ data: { details: { fingerprints: {} } } }),
    'POST /api/deviations/:id/confirm-live': readyFile({ publishState: 'unknown' }),
    'POST /api/deviations/:id/publish-again': readyFile({ publishState: 'unknown' }),
    'PATCH /api/deviations/:id/files/reorder': readyFile({ sortOrder: 5 }),
    'GET /api/agent-keys/covering': coveredByAdmin,
    'DELETE /api/agent-keys/:id/accounts/me': coveredByAdmin,
    'DELETE /api/price-presets/:id': () => prisma.saleQueue.deleteMany(),
    'DELETE /api/generation/connections/:id': () => prisma.generationRecipe.deleteMany(),
    'POST /api/uploads/complete': async () => {
      const storageKey = `deviations/${KENJI.account}/upload---a.png`;
      s3.put(storageKey);
      await prisma.storageDeletion.create({
        data: { storageKey, nextAttemptAt: inDays(1) },
      });
      return { ...BODY, fileId: uuid('new-file'), storageKey };
    },
  };

  let tables: string[];
  /** Everything stored that has to do with kenji, in the database and in Redis. */
  async function traces(): Promise<string[]> {
    tables ??= (
      await prisma.$queryRaw`SELECT table_name AS name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`
    )
      .map(({ name }: { name: string }) => name)
      .filter((name: string) => name !== 'session' && name !== '_prisma_migrations');
    const marks = [SECRET, 'da-kenji', ...Object.values(KENJI)];
    const isKenjis = (row: string) => marks.some((mark) => row.includes(mark));
    const rows = await Promise.all(
      tables.map(async (name) =>
        (await prisma.$queryRawUnsafe(`SELECT row_to_json(t)::text AS row FROM "${name}" t`)).map(
          ({ row }: { row: string }) => `${name} ${row}`
        )
      )
    );
    // Public lists of DeviantArt are cached for everyone, by the id that was asked for
    const isOfNobody = (key: string) =>
      /^(sess:|isekai:v1:browse:global:)/.test(key) || key.includes(`:user:${uuid('yuki')}:`);
    const keys = (await redis.keys('*')).filter((key) => !isOfNobody(key));
    return [...rows.flat(), ...keys].filter(isKenjis).sort();
  }

  describe('every route', () => {
    let browser: Browser;
    let routes: AppRoute[];

    beforeAll(async () => {
      const { app, base } = await start('redis');
      routes = routesOf(app).filter(
        // Its own test has the routes of a login. The others say nothing about an account.
        ({ path }) => !/^\/(mcp|api\/(auth|config|health|ready|comfyui))(\/|$)/.test(path)
      );
      browser = new Browser(base);
    });

    let session: string;
    async function reset() {
      await clear();
      if (session) await redis.set(`sess:${idOf(browser)}`, session);
      await addAccount('mira', 'admin');
      await addAccount('kenji');
      await addAccount('yuki');
      await fillKenji();
      tokens.length = 0;
      logged.length = 0;
    }

    const isForAdmins = ({ path }: AppRoute) => /^\/api\/(admin|cache)(\/|$)/.test(path);

    /** The route with every id of kenji that could fit, in the address and in the body. */
    async function callAs(username: string, { method, path }: AppRoute, prepared: unknown) {
      const name = `${method} ${path}`;
      const body = method === 'GET' ? undefined : (prepared ?? BODIES[name] ?? BODY);
      const addresses = path.includes(':')
        ? Object.values(KENJI).map((id) => path.replace(/:\w+/g, id))
        : [path];
      const answers = [];
      for (const plain of ADDRESSES[name] ? [ADDRESSES[name]] : addresses) {
        const address = QUERIES[name] ? `${plain}?${QUERIES[name]}` : plain;
        const answer = await browser.send(method, address, { account: uuid(username), body });
        const sent = address + JSON.stringify(body);
        const text = JSON.stringify(answer.body) ?? '';
        /** What it says about kenji that was not in the request */
        const told = [SECRET, 'da-kenji', ...Object.values(KENJI)].filter(
          (mark) => text.includes(mark) && !sent.includes(mark)
        );
        answers.push({ ...answer, text, told });
      }
      return answers;
    }

    it("keeps what is kenji's from yuki, although both are signed in here", async () => {
      await reset();
      for (const username of ['mira', 'kenji', 'yuki']) {
        deviantArt.visitor = { userid: `da-${username}`, username };
        await browser.login({ intent: 'add' });
      }
      expect(await browser.accounts()).toEqual(['mira', 'kenji', 'yuki']);
      session = (await redis.get(`sess:${idOf(browser)}`))!;
      const unreached: string[] = [];

      for (const route of routes) {
        const name = `${route.method} ${route.path}`;
        await reset();
        const body = BODIES_OF_SETUPS.has(name)
          ? await SETUPS[name](browser)
          : void (await SETUPS[name]?.(browser));
        const before = await traces();
        expect(before.length).toBeGreaterThan(30);

        const answers = await callAs('yuki', route, body);
        expect({ name, signedOut: answers.filter(({ status }) => status === 401) }).toEqual({
          name,
          signedOut: [],
        });
        // A post of another account in the same session may be opened there
        const leaks = answers.filter(
          ({ told, body: said }) => told.length > 0 && said.code !== 'other_account'
        );
        expect({ name, leaks }).toEqual({ name, leaks: [] });
        if (isForAdmins(route)) {
          expect({ name, statuses: [...new Set(answers.map(({ status }) => status))] }).toEqual({
            name,
            statuses: [403],
          });
        }
        expect({ name, logs: logged.filter((line) => line.includes(SECRET)) }).toEqual({
          name,
          logs: [],
        });
        const after = await traces();
        expect({
          name,
          gone: before.filter((row) => !after.includes(row)),
          added: after.filter((row) => !before.includes(row)),
        }).toEqual({ name, gone: [], added: [] });
        expect({ name, tokens: tokens.filter((token) => token.includes('kenji')) }).toEqual({
          name,
          tokens: [],
        });

        // The same calls do work for who may make them, or the test above would say nothing
        const usedTokens = tokens.splice(0).length > 0;
        const own = await callAs(isForAdmins(route) ? 'mira' : 'kenji', route, body);
        // Nobody gets to see a token, not even its own account or the log
        const isToken = (text: string) => /(token|refresh)-(mira|kenji|yuki)/.test(text);
        const said = [...answers, ...own].map(({ text }) => text);
        expect({ name, tokens: [...said, ...logged].filter(isToken) }).toEqual({
          name,
          tokens: [],
        });
        const isOther = ({ status, text }: (typeof own)[number], index: number) =>
          status < 300 && text !== answers[index].text;
        const hasWorked = own.some(({ status, told }) => status < 300 && told.length > 0);
        if (
          !hasWorked &&
          !((ANSWERS_DIFFER.has(name) || isForAdmins(route)) && own.some(isOther)) &&
          tokens.length === 0 &&
          !(SHARED.has(name) && usedTokens) &&
          (await traces()).join() === before.join()
        ) {
          unreached.push(
            `${name}: ${own.map(({ status, text }) => `${status} ${text.slice(0, 200)}`)}`
          );
        }
      }

      // Such a route needs an entry in BODIES, QUERIES or SETUPS
      expect(unreached).toEqual([]);
    }, 600_000);

    it('answers each of many requests at once for the account it names', async () => {
      await reset();
      const names = Array.from({ length: 60 }, (_, index) => ['mira', 'kenji', 'yuki'][index % 3]);
      const answers = await Promise.all(
        names.map((name) => browser.get('/api/posts?tab=review', uuid(name)))
      );
      expect(answers.map(({ status, body }) => [status, body.total])).toEqual(
        names.map((name) => [200, name === 'kenji' ? 1 : 0])
      );
    });
  });

  describe('keys', () => {
    it('open their own routes only, for their own account only', async () => {
      const { app, base } = await start('redis');
      await clear();
      await addAccount('kenji');
      await addAccount('yuki');
      const { generateApiKey } = await import('./lib/api-key-utils.js');
      const { generateAgentKey } = await import('./lib/agent-access.js');
      const [upload, revoked, agent] = [generateApiKey(), generateApiKey(), generateAgentKey()];
      const own = { userId: uuid('yuki'), name: 'key' };
      for (const [{ hash, prefix }, revokedAt] of [
        [upload, null],
        [revoked, new Date()],
      ] as const) {
        await prisma.apiKey.create({
          data: { ...own, keyHash: hash, keyPrefix: prefix, revokedAt },
        });
      }
      await prisma.agentKey.create({
        data: {
          ...own,
          keyHash: agent.hash,
          keyPrefix: agent.prefix,
          permissions: ['edit', 'schedule', 'publish'],
          expiresAt: inDays(1),
          accounts: { create: { userId: own.userId } },
        },
      });

      const ask = async (key: string, { method, path }: AppRoute, headers = {}) => {
        const { status } = await new Browser(base).send(method, path.replace(/:\w+/g, uuid('x')), {
          account: KENJI.account,
          body: method === 'GET' ? undefined : {},
          headers: { authorization: `Bearer ${key}`, ...headers },
        });
        return status;
      };
      const isOpen = ({ path }: AppRoute) => /^\/api\/(auth|config|health|ready)(\/|$)/.test(path);
      const routes = routesOf(app)
        .filter((route) => !isOpen(route))
        // Its one route takes every method
        .map((route) => (route.path === '/mcp' ? { ...route, method: 'POST' } : route));
      expect(routes.length).toBeGreaterThan(130);
      for (const route of routes) {
        const isForUploadKeys = /^\/api\/(comfyui|sale-queue|subscription-queue)(\/|$)/.test(
          route.path
        );
        const isForAgents = route.path === '/mcp';
        expect({ route, isOpen: (await ask(upload.key, route)) !== 401 }).toEqual({
          route,
          isOpen: isForUploadKeys,
        });
        expect({ route, isOpen: (await ask(agent.key, route)) !== 401 }).toEqual({
          route,
          isOpen: isForAgents,
        });
        expect({ route, status: await ask(revoked.key, route) }).toEqual({ route, status: 401 });
      }
    }, 60_000);
  });

  describe.each(['redis', 'postgres'] as const)('sessions in %s', (choice) => {
    let store: Store;
    let base: string;

    beforeAll(async () => {
      ({ store, base } = await start(choice));
    });
    beforeEach(async () => {
      await clear();
      await addAccount('mira', 'admin');
      await addAccount('kenji');
      await addAccount('yuki');
      deviantArt.meanwhile = async () => {};
    });

    const signIn = async (...usernames: string[]) => {
      const browser = new Browser(base);
      for (const username of usernames) {
        deviantArt.visitor = { userid: `da-${username}`, username };
        await browser.login({ intent: 'add' });
      }
      return browser;
    };
    const load = (id: string) =>
      new Promise<any>((done, fail) =>
        store.get(id, (error, found) => (error ? fail(error) : done(found ?? null)))
      );

    it('lose a removed member, also old ones, and keep everyone else', async () => {
      const admin = await signIn('mira');
      const shared = await signIn('kenji', 'yuki');
      const alone = await signIn('kenji');
      const other = await signIn('yuki');
      await new Promise<void>((done, fail) =>
        store.set(
          'old',
          { cookie: { originalMaxAge: DAY, expires: inDays(1) }, userId: KENJI.account } as never,
          (error) => (error ? fail(error) : done())
        )
      );

      const { status } = await admin.send('DELETE', `/api/admin/team/${KENJI.member}`, {
        account: uuid('mira'),
      });
      expect(status).toBe(200);

      expect(await load(idOf(alone))).toBeNull();
      expect(await load('old')).toBeNull();
      expect((await load(idOf(shared))).accounts).toMatchObject([{ userId: uuid('yuki') }]);
      expect((await alone.get('/api/templates', KENJI.account)).status).toBe(401);
      expect((await shared.get('/api/templates', KENJI.account)).body.code).toBe(
        'account_not_signed_in'
      );
      for (const browser of [shared, other]) {
        expect(await browser.accounts()).toEqual(['yuki']);
        expect((await browser.get('/api/templates', uuid('yuki'))).status).toBe(200);
      }
      expect(await admin.accounts()).toEqual(['mira']);
    });

    it('keep a sign-out that happens while another tab adds an account', async () => {
      const browser = await signIn('mira', 'yuki');
      deviantArt.visitor = { userid: 'da-kenji', username: 'kenji' };
      deviantArt.meanwhile = async () => {
        await browser.post('/api/auth/sign-out', { accountId: uuid('mira') });
      };
      await browser.login({ intent: 'add' });
      expect(await browser.accounts()).toEqual(['yuki', 'kenji']);
    });

    it('are not brought back by requests that were still running', async () => {
      const browser = await signIn('mira', 'kenji');
      const { cookie } = browser;
      const requests = Array.from({ length: 20 }, () =>
        browser.send('GET', '/api/auth/session', { cookie })
      );
      await browser.post('/api/auth/sign-out', { accountId: uuid('mira') });
      await Promise.all(requests);
      expect(await browser.accounts()).toEqual(['kenji']);
      await browser.post('/api/auth/sign-out', { all: true });
      expect(await load(idOf({ cookie } as Browser))).toBeNull();
    });

    it('of the earlier version work on, with many requests at once', async () => {
      const { createHmac } = await import('node:crypto');
      const old = {
        cookie: { originalMaxAge: 7 * DAY, expires: inDays(7) },
        userId: KENJI.account,
      };
      await new Promise<void>((done, fail) =>
        store.set('old', old as never, (error) => (error ? fail(error) : done()))
      );
      const signature = createHmac('sha256', 'test').update('old').digest('base64');
      const browser = new Browser(base);
      browser.cookie = `connect.sid=${encodeURIComponent(`s:old.${signature.replace(/=+$/, '')}`)}`;
      const answers = await Promise.all(
        Array.from({ length: 10 }, () => browser.get('/api/templates', KENJI.account))
      );
      expect(answers.map(({ status }) => status)).toEqual(Array(10).fill(200));
      const session = await load('old');
      expect(session.accounts).toMatchObject([{ userId: KENJI.account }]);
      expect(session.userId).toBeUndefined();
    });
  });
});
