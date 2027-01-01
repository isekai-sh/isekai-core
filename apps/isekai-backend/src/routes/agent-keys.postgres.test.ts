/**
 * Agent keys on a real Postgres, over HTTP: who may make, see, change and end them, what a key
 * may do, its limits and the activity log.
 *
 * Needs an empty, migrated database, which it clears:
 *   INTEGRATION_DATABASE_URL=postgresql://... \
 *     pnpm --filter isekai-backend exec vitest run agent-keys.postgres
 */
import 'express-async-errors';
import type { Server } from 'node:http';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const isConfigured = vi.hoisted(() => {
  const { INTEGRATION_DATABASE_URL } = process.env;
  if (!INTEGRATION_DATABASE_URL) return false;
  process.env.DATABASE_URL = INTEGRATION_DATABASE_URL;
  process.env.REDIS_URL ??= 'redis://localhost:1';
  return true;
});
vi.mock('../lib/logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../middleware/rate-limit.js', () => {
  const pass = (_req: unknown, _res: unknown, next: () => void) => next();
  return { agentBadKeyLimiter: pass, comfyUIBadKeyLimiter: pass };
});

const DAY_MS = 24 * 60 * 60 * 1000;
const ALL = ['edit', 'schedule', 'publish', 'automations'];

describe.skipIf(!isConfigured)('agent keys', () => {
  let prisma: any;
  let access: typeof import('../lib/agent-access.js');
  let server: Server;
  let url: string;

  async function http(
    method: string,
    path: string,
    headers: Record<string, string>,
    body?: object
  ) {
    const response = await fetch(url + path, {
      method,
      headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body && JSON.stringify(body),
    });
    const text = await response.text();
    return {
      code: response.status,
      body: text ? JSON.parse(text) : null,
      headers: response.headers,
    };
  }
  const as = (user: string, method: string, path = '', body?: object) =>
    http(method, '/agent-keys' + path, { 'x-user': user }, body);
  const withKey = (key: string, path = '/agent') =>
    http('GET', path, { authorization: `Bearer ${key}` });
  const signIn = async (key: string) => (await access.authenticateAgent(key))!;

  async function create(user: string, settings: object = {}) {
    const made = await as(user, 'POST', '', {
      name: 'Agent',
      accountIds: [user],
      permissions: ALL,
      ...settings,
    });
    expect(made.code).toBe(201);
    return made.body as { id: string; key: string; [field: string]: any };
  }
  const request = (keyId: string, userId: string, fields: object = {}) =>
    prisma.agentRequest.create({
      data: {
        keyId,
        userId,
        requestId: `r-${Math.random()}`,
        kind: 'publish_now',
        expiresAt: new Date(Date.now() + DAY_MS),
        ...fields,
      },
    });
  const stateOf = async ({ id }: { id: string }) =>
    (await prisma.agentRequest.findUnique({ where: { id } })).state;

  beforeAll(async () => {
    ({ prisma } = await import('../db/index.js'));
    access = await import('../lib/agent-access.js');
    const { agentKeysRouter } = await import('./agent-keys.js');
    const { agentAuthMiddleware } = await import('../middleware/agent-auth.js');
    const { apiKeyAuthMiddleware } = await import('../middleware/api-key-auth.js');
    const { hybridAuthMiddleware } = await import('../middleware/hybrid-auth.js');
    const { errorHandler } = await import('../middleware/error.js');

    const app = express();
    app.use(express.json());
    const signedIn: express.RequestHandler = async (req, _res, next) => {
      req.user = await prisma.user.findUnique({ where: { id: req.headers['x-user'] } });
      next();
    };
    const ok: express.RequestHandler = (req, res) => void res.json({ agent: req.agent ?? null });
    app.use('/agent-keys', signedIn, agentKeysRouter);
    app.get('/agent', agentAuthMiddleware, ok);
    app.get('/comfyui', apiKeyAuthMiddleware, ok);
    app.get('/queue', hybridAuthMiddleware, ok);
    app.use(errorHandler);
    await new Promise<void>((resolve) => (server = app.listen(0, '127.0.0.1', resolve)));
    url = `http://127.0.0.1:${(server.address() as any).port}`;
  });

  const clear = () => prisma.$executeRawUnsafe('TRUNCATE users, instance_users CASCADE');

  beforeEach(async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await clear();
    for (const id of ['admin', 'artist', 'other']) {
      await prisma.user.create({
        data: {
          id,
          deviantartId: `da-${id}`,
          username: id,
          accessToken: 'secret-access',
          refreshToken: 'secret-refresh',
          tokenExpiresAt: new Date(),
          refreshTokenExpiresAt: new Date(),
        },
      });
      await prisma.instanceUser.create({
        data: { daUserId: `da-${id}`, daUsername: id, role: id === 'admin' ? 'admin' : 'member' },
      });
    }
  });

  afterAll(async () => {
    await clear();
    await new Promise((resolve) => server.close(resolve));
    await prisma.$disconnect();
  });

  describe('making a key', () => {
    it('shows the key once and stores only its hash', async () => {
      const made = await create('artist');
      expect(made.key).toMatch(/^isa_[a-f0-9]{64}$/);

      const [{ row }] = await prisma.$queryRaw`SELECT k::text AS row FROM agent_keys k`;
      expect(row).not.toContain(made.key.slice(12));
      const list = JSON.stringify((await as('artist', 'GET')).body);
      expect(list).not.toContain(made.key.slice(12));
      expect(list).not.toMatch(/hash|secret-/i);
      expect(JSON.stringify(made)).not.toMatch(/hash|secret-/i);
    });

    it('has the defaults of the design', async () => {
      const made = await create('artist', { permissions: undefined });
      expect(made).toMatchObject({
        permissions: [],
        callsPerMinute: 120,
        postsPerDay: 50,
        publishNeedsApproval: true,
        state: 'active',
        postsUsedToday: 0,
      });
      const days = (Date.parse(made.expiresAt) - Date.now()) / DAY_MS;
      expect(days).toBeGreaterThan(89.9);
      expect(days).toBeLessThanOrEqual(90);
    });

    it('covers every account for an admin, and only their own for a member', async () => {
      const made = await create('admin', { accountIds: ['admin', 'artist', 'other'] });
      expect((await signIn(made.key)).accountIds).toEqual(['admin', 'artist', 'other']);

      for (const accountIds of [['other'], ['artist', 'other']]) {
        const refused = await as('artist', 'POST', '', { name: 'x', accountIds });
        expect(refused.code).toBe(403);
      }
      expect((await as('admin', 'POST', '', { name: 'x', accountIds: ['gone'] })).code).toBe(400);

      const names = async (user: string) =>
        (await as(user, 'GET', '/accounts')).body.accounts.map((row: any) => row.username);
      expect(await names('admin')).toEqual(['admin', 'artist', 'other']);
      expect(await names('artist')).toEqual(['artist']);
    });

    it('lets only an admin turn approval off', async () => {
      const settings = { publishNeedsApproval: false };
      expect(
        (await as('artist', 'POST', '', { name: 'x', accountIds: ['artist'], ...settings })).code
      ).toBe(403);
      const { id } = await create('artist');
      expect((await as('artist', 'PATCH', `/${id}`, settings)).code).toBe(403);
      expect((await as('admin', 'PATCH', `/${id}`, settings)).body).toMatchObject(settings);
      expect(await create('admin', settings)).toMatchObject(settings);
    });

    it.each([
      { name: '' },
      { accountIds: [] },
      { permissions: ['admin'] },
      { callsPerMinute: 0 },
      { postsPerDay: 1.5 },
      { expiresAt: '2020-01-01T00:00:00Z' },
      { expiresAt: '2999-01-01T00:00:00Z' },
      { expiresAt: 'tomorrow' },
      { keyHash: 'x' },
    ])('refuses %j', async (settings) => {
      const body = { name: 'x', accountIds: ['artist'], ...settings };
      expect((await as('artist', 'POST', '', body)).code).toBe(400);
      expect(await prisma.agentKey.count()).toBe(0);
    });
  });

  describe('managing keys', () => {
    it('shows and opens a key only to its maker and admins', async () => {
      const { id } = await create('artist');
      const ids = async (user: string) => (await as(user, 'GET')).body.keys.map((k: any) => k.id);
      expect(await ids('artist')).toEqual([id]);
      expect(await ids('admin')).toEqual([id]);
      expect(await ids('other')).toEqual([]);

      for (const [method, path, body] of [
        ['PATCH', `/${id}`, { name: 'mine' }],
        ['DELETE', `/${id}`],
        ['DELETE', `/${id}/accounts/me`],
        ['GET', `/${id}/activity`],
      ] as const) {
        expect((await as('other', method, path, body)).code).toBe(404);
      }
      expect(await prisma.agentKey.findUnique({ where: { id } })).toMatchObject({
        name: 'Agent',
        revokedAt: null,
      });
    });

    it('changes only what is sent', async () => {
      const made = await create('artist', { callsPerMinute: 7 });
      const { body } = await as('artist', 'PATCH', `/${made.id}`, { name: 'New' });
      const { key: _key, ...rest } = made;
      expect(body).toEqual({ ...rest, name: 'New' });
    });

    it('does not widen the key of a member to other accounts, whoever edits it', async () => {
      const { id } = await create('artist');
      const change = { accountIds: ['artist', 'other'] };
      expect((await as('admin', 'PATCH', `/${id}`, change)).code).toBe(403);
    });

    it('revokes at once, for good, and cancels what waits', async () => {
      const { id, key } = await create('artist');
      const waiting = await request(id, 'artist');
      const done = await request(id, 'artist', { state: 'done' });
      expect((await withKey(key)).code).toBe(200);

      expect((await as('artist', 'DELETE', `/${id}`)).code).toBe(204);

      expect((await withKey(key)).code).toBe(401);
      expect([await stateOf(waiting), await stateOf(done)]).toEqual(['cancelled', 'done']);
      expect((await as('artist', 'GET')).body.keys[0].state).toBe('revoked');
      const expiresAt = new Date(Date.now() + DAY_MS).toISOString();
      expect((await as('admin', 'PATCH', `/${id}`, { expiresAt })).code).toBe(409);
    });

    it('cancels what waits for an account or permission that is taken away', async () => {
      const { id } = await create('admin', { accountIds: ['admin', 'artist'] });
      const [own, theirs] = [await request(id, 'admin'), await request(id, 'artist')];
      await as('admin', 'PATCH', `/${id}`, { accountIds: ['admin'] });
      expect([await stateOf(own), await stateOf(theirs)]).toEqual(['waiting', 'cancelled']);
      await as('admin', 'PATCH', `/${id}`, { permissions: ['edit'] });
      expect(await stateOf(own)).toBe('cancelled');
    });
  });

  describe('artists and the keys of an admin', () => {
    it('shows them the key, without the other accounts or the key prefix', async () => {
      const { id } = await create('admin', { accountIds: ['artist', 'other'] });
      const { body } = await as('artist', 'GET', '/covering');
      expect(body.keys).toMatchObject([{ id, creator: { username: 'admin' }, permissions: ALL }]);
      expect(JSON.stringify(body)).not.toMatch(/other|isa_/);
      expect((await as('admin', 'GET', '/covering')).body.keys).toEqual([]);
    });

    it('lets them leave at once, and an admin cannot put them back', async () => {
      const { id, key } = await create('admin', { accountIds: ['artist', 'other'] });
      const [mine, theirs] = [await request(id, 'artist'), await request(id, 'other')];

      expect((await as('artist', 'DELETE', `/${id}/accounts/me`)).code).toBe(204);

      expect((await signIn(key)).accountIds).toEqual(['other']);
      expect([await stateOf(mine), await stateOf(theirs)]).toEqual(['cancelled', 'waiting']);
      expect((await as('artist', 'GET', '/covering')).body.keys).toEqual([]);

      const back = await as('admin', 'PATCH', `/${id}`, { accountIds: ['artist', 'other'] });
      expect(back.code).toBe(409);
      expect(back.body.message).toMatch(/artist removed their account/);
      await as('admin', 'PATCH', `/${id}`, { accountIds: ['other'] });
      expect((await as('admin', 'PATCH', `/${id}`, { accountIds: ['artist'] })).code).toBe(409);
      expect((await signIn(key)).accountIds).toEqual(['other']);
    });

    it('stops covering others when its maker is no longer an admin', async () => {
      const { key } = await create('admin', { accountIds: ['admin', 'artist'] });
      await prisma.instanceUser.updateMany({ data: { role: 'member' } });
      expect((await signIn(key)).accountIds).toEqual(['admin']);
    });
  });

  describe('signing in', () => {
    it('gives the same answer for every key that does not work', async () => {
      const revoked = await create('artist');
      await as('artist', 'DELETE', `/${revoked.id}`);
      const expired = await create('artist');
      await prisma.agentKey.update({
        where: { id: expired.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });

      const answers = [];
      for (const key of [revoked.key, expired.key, 'isa_' + '0'.repeat(64), 'nonsense']) {
        const { code, body, headers } = await withKey(key);
        answers.push({ code, body, authenticate: headers.get('www-authenticate') });
      }
      answers.push(
        (({ code, body }) => ({ code, body, authenticate: 'Bearer' }))(
          await http('GET', '/agent', {})
        )
      );
      expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1);
      expect(answers[0]).toMatchObject({ code: 401, authenticate: 'Bearer' });
    });

    it('keeps agent keys and API keys apart', async () => {
      const { generateApiKey } = await import('../lib/api-key-utils.js');
      const apiKey = generateApiKey();
      await prisma.apiKey.create({
        data: { userId: 'artist', name: 'k', keyHash: apiKey.hash, keyPrefix: apiKey.prefix },
      });
      const agentKey = (await create('artist')).key;

      expect((await withKey(apiKey.key, '/comfyui')).code).toBe(200);
      expect((await withKey(apiKey.key, '/queue')).code).toBe(200);
      expect((await withKey(apiKey.key)).code).toBe(401);
      expect((await withKey(agentKey)).code).toBe(200);
      expect((await withKey(agentKey, '/comfyui')).code).toBe(401);
      expect((await withKey(agentKey, '/queue')).code).toBe(401);
    });

    it('saves when a key was last used', async () => {
      const { key } = await create('artist');
      await withKey(key);
      await vi.waitFor(async () =>
        expect((await as('artist', 'GET')).body.keys[0].lastUsedAt).not.toBeNull()
      );
    });
  });

  describe('daily limit', () => {
    const use = (keyId: string) => access.withDailyPost(keyId, async () => 'done');
    const used = async () => (await as('artist', 'GET')).body.keys[0].postsUsedToday;

    it('holds when many posts are scheduled at the same time', async () => {
      const { id } = await create('artist', { postsPerDay: 3 });
      const results = await Promise.allSettled(Array.from({ length: 10 }, () => use(id)));
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(3);
      expect((results.find((r) => r.status === 'rejected') as any).reason).toMatchObject({
        reason: 'daily_limit',
      });
      expect(await used()).toBe(3);
    });

    it('gives a post back if it was not scheduled, and starts again the next day', async () => {
      const { id } = await create('artist', { postsPerDay: 1 });
      const failing = access.withDailyPost(id, async () => {
        throw new Error('not a draft');
      });
      await expect(failing).rejects.toThrow('not a draft');
      expect(await used()).toBe(0);
      await use(id);
      await expect(use(id)).rejects.toMatchObject({ reason: 'daily_limit' });

      const yesterday = new Date(access.serverDay().getTime() - DAY_MS);
      await prisma.agentKey.update({ where: { id }, data: { postsUsedOn: yesterday } });
      expect(await used()).toBe(0);
      expect(await use(id)).toBe('done');
    });

    it('stops with the key', async () => {
      const { id } = await create('artist');
      await as('artist', 'DELETE', `/${id}`);
      await expect(use(id)).rejects.toMatchObject({ reason: 'key_invalid' });
    });
  });

  describe('checking again before acting on a request', () => {
    const check = (keyId: string, accountId = 'artist', permission: any = 'publish') =>
      prisma.$transaction((tx: any) =>
        access.assertStillAllowed(tx, keyId, { permission, accountId })
      );

    it('sees every way in which access can have ended', async () => {
      const { id } = await create('admin', { accountIds: ['artist'], permissions: ['publish'] });
      expect(await check(id)).toMatchObject({ keyId: id, publishNeedsApproval: true });
      await expect(check(id, 'artist', 'edit')).rejects.toMatchObject({
        reason: 'missing_permission',
      });
      await expect(check(id, 'other')).rejects.toMatchObject({ reason: 'account_not_covered' });
      await as('artist', 'DELETE', `/${id}/accounts/me`);
      await expect(check(id)).rejects.toMatchObject({ reason: 'account_not_covered' });
      await as('admin', 'DELETE', `/${id}`);
      await expect(check(id)).rejects.toMatchObject({ reason: 'key_invalid' });
    });

    it('makes a revocation wait, so nothing is left waiting afterwards', async () => {
      const { id } = await create('artist');
      let revoked: Promise<unknown>;
      await prisma.$transaction(async (tx: any) => {
        await access.assertStillAllowed(tx, id, { permission: 'publish', accountId: 'artist' });
        revoked = as('artist', 'DELETE', `/${id}`);
        await new Promise((resolve) => setTimeout(resolve, 200));
        await tx.agentRequest.create({
          data: {
            keyId: id,
            userId: 'artist',
            requestId: 'late',
            kind: 'publish_now',
            expiresAt: new Date(Date.now() + DAY_MS),
          },
        });
      });
      await revoked!;
      expect((await prisma.agentRequest.findFirst()).state).toBe('cancelled');
    });
  });

  describe('activity', () => {
    it('logs each call with its posts, and shows artists only their own part', async () => {
      const { id, key } = await create('admin', { accountIds: ['artist', 'other'] });
      const agent = await signIn(key);
      await access.runAgentCall(agent, { tool: 'get_post', permission: null }, async (call) => {
        call.requireAccount('artist');
        call.done('artist', ['p1']);
      });
      await access.runAgentCall(
        agent,
        { tool: 'update_posts', permission: 'edit' },
        async (call) => {
          call.done('artist', ['p1']);
          call.refused('Post of other is published.', 'other', 'p2');
        }
      );
      await access
        .runAgentCall(agent, { tool: 'list_folders', permission: null }, async (call) =>
          call.requireAccount('admin')
        )
        .catch(() => {});

      const all = (await as('admin', 'GET', `/${id}/activity`)).body;
      expect(all.nextCursor).toBeNull();
      expect(all.activity).toMatchObject([
        { tool: 'list_folders', result: 'refused', accounts: [] },
        {
          tool: 'update_posts',
          result: 'partial',
          message: '1 refused: Post of other is published.',
        },
        { tool: 'get_post', result: 'done', accounts: [{ id: 'artist', postIds: ['p1'] }] },
      ]);
      expect(all.activity[1].accounts).toHaveLength(2);

      const mine = (await as('artist', 'GET', `/${id}/activity`)).body;
      expect(mine.activity.map((row: any) => [row.tool, row.accounts.length])).toEqual([
        ['update_posts', 1],
        ['get_post', 1],
      ]);
      expect(JSON.stringify(mine)).not.toMatch(/other|p2/);

      // Still theirs to see after leaving
      await as('artist', 'DELETE', `/${id}/accounts/me`);
      expect((await as('artist', 'GET', `/${id}/activity`)).body).toEqual(mine);
    });

    it('comes in pages', async () => {
      const { id } = await create('artist');
      const createdAt = new Date();
      await prisma.agentActivity.createMany({
        data: Array.from({ length: 5 }, (_, n) => ({ keyId: id, tool: `t${n}`, createdAt })),
      });
      const seen: string[] = [];
      let cursor: string | null = '';
      do {
        const query: string = `?limit=2${cursor && `&cursor=${cursor}`}`;
        const { body } = await as('artist', 'GET', `/${id}/activity${query}`);
        seen.push(...body.activity.map((row: any) => row.tool));
        cursor = body.nextCursor;
      } while (cursor);
      expect(seen.sort()).toEqual(['t0', 't1', 't2', 't3', 't4']);
      expect((await as('artist', 'GET', `/${id}/activity?limit=0`)).code).toBe(400);
    });
  });
});
