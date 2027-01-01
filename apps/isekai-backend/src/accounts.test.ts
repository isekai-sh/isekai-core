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
 * Several accounts in one browser, with the whole API, its real middleware and a stand-in for the
 * login of DeviantArt. What belongs to whom is tested in accounts.postgres.test.ts.
 */
import type { Server } from 'node:http';
import type { Express } from 'express';
import session from 'express-session';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_HEADER, MAX_SESSION_ACCOUNTS } from '@isekai/shared/api';
import {
  Browser,
  fakeDeviantArt,
  listen,
  routesOf,
  type AppRoute,
} from './test-helpers/browser.js';

const DAY = 24 * 60 * 60_000;

const world = vi.hoisted(() => {
  Object.assign(process.env, {
    DATABASE_URL: 'postgresql://127.0.0.1:1/none',
    REDIS_URL: 'redis://127.0.0.1:1',
    DEVIANTART_CLIENT_ID: 'test',
    DEVIANTART_CLIENT_SECRET: 'test',
    DEVIANTART_REDIRECT_URI: 'http://localhost:4000/api/auth/deviantart/callback',
    S3_ACCESS_KEY_ID: 'test',
    S3_SECRET_ACCESS_KEY: 'test',
    S3_BUCKET_NAME: 'test',
    S3_PUBLIC_URL: 'http://127.0.0.1:1/files',
    SESSION_SECRET: 'test',
    SESSION_MAX_AGE_DAYS: '7',
    FRONTEND_URL: 'http://localhost:3000',
  });
  return {
    users: [] as any[],
    members: [] as any[],
    settings: null as null | { teamInvitesEnabled: boolean },
    spaceOutOverdue: vi.fn(),
  };
});

vi.mock('./db/index.js', async (original) => {
  const { users, members } = world;
  const find = ({ where }: any) =>
    users.find(({ id, deviantartId }) => id === where.id || deviantartId === where.deviantartId);
  const findUser = async (query: any) => {
    const user = find(query);
    return user ? { ...user } : null;
  };
  const prisma = {
    user: {
      findUnique: findUser,
      findMany: async ({ where }: any = {}) =>
        users.filter(({ id }) => !where || where.id.in.includes(id)),
      count: async () => users.length,
      upsert: async ({ where, create, update }: any) => {
        const existing = find({ where });
        if (existing) {
          // As { increment: 1 } does
          return Object.assign(existing, update, { credentialVersion: 1 });
        }
        users.push({ id: `id-${create.username}`, deviantArtAuthState: 'active', ...create });
        return users.at(-1);
      },
    },
    instanceUser: {
      findUnique: async ({ where }: any) =>
        members.find(({ daUserId }) => daUserId === where.daUserId) ?? null,
      count: async () => members.length,
      create: async ({ data }: any) => (members.push({ id: data.daUserId, ...data }), data),
      update: async () => ({}),
    },
    instanceSettings: { findUnique: async () => world.settings },
    deviation: { count: async ({ where }: any = {}) => (where?.userId === 'id-mira' ? 3 : 1) },
  };
  return { ...(await original<object>()), prisma };
});
vi.mock('./lib/pause.js', async (original) => ({
  ...(await original<object>()),
  spaceOutOverdue: world.spaceOutOverdue,
}));
vi.mock('./lib/post-row.js', async (original) => ({
  ...(await original<object>()),
  tabWhere: (userId: string, tab: string) => ({ userId, tab }),
}));

const deviantArt = fakeDeviantArt();
const store = new session.MemoryStore();
let app: Express;
let server: Server;
let base: string;
let browser: Browser;

const addUser = (username: string, role = 'member', fields: object = {}) => {
  const far = new Date(Date.now() + 90 * DAY);
  world.users.push({
    id: `id-${username}`,
    deviantartId: `da-${username}`,
    username,
    avatarUrl: null,
    deviantArtAuthState: 'active',
    refreshTokenExpiresAt: far,
    ...fields,
  });
  world.members.push({ id: `da-${username}`, daUserId: `da-${username}`, role });
};
const visitAs = (username: string) => {
  deviantArt.visitor = { userid: `da-${username}`, username };
};
/** Signed in one after the other, each with an own login */
const signIn = async (...usernames: string[]) => {
  for (const [index, username] of usernames.entries()) {
    visitAs(username);
    await browser.login({ intent: index === 0 ? 'sign_in' : 'add' });
  }
};
const stored = () =>
  new Promise<Record<string, any>>((done) =>
    store.all((_error, sessions) => done(sessions as Record<string, any>))
  );
const idOf = (cookie: string) => /s:([^.]+)/.exec(decodeURIComponent(cookie))![1];

beforeAll(async () => {
  for (const method of ['error', 'warn', 'log'] as const) {
    vi.spyOn(console, method).mockImplementation(() => {});
  }
  const { createApp } = await import('./app.js');
  app = createApp({ sessionStore: store });
  ({ server, base } = await listen(app));
});
beforeEach(() => {
  world.users.length = 0;
  world.members.length = 0;
  world.settings = null;
  world.spaceOutOverdue.mockReset().mockResolvedValue({ moved: [] });
  deviantArt.meanwhile = async () => {};
  deviantArt.codes = [];
  store.clear();
  browser = new Browser(base);
  addUser('mira', 'admin');
  addUser('kenji');
});
afterEach(() => vi.useRealTimers());
afterAll(() => {
  server.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('every route that is not about signing in (rules 1, 2 and 6)', () => {
  // The endpoint for agents, /mcp, takes agent keys only and never looks at a session
  const isOpen = ({ path }: AppRoute) => !/^\/api\/(?!(auth|config|health|ready)(\/|$))/.test(path);
  const isForKeys = ({ path }: AppRoute) => path.startsWith('/api/comfyui');
  const closed = () => routesOf(app).filter((route) => !isOpen(route) && !isForKeys(route));
  const ask = ({ method, path }: AppRoute, account?: string) =>
    browser.send(method, path.replace(/:\w+/g, 'some-id'), {
      account,
      ...(method === 'GET' ? {} : { body: {} }),
    });

  it('is found by this test', () => {
    const paths = closed().map(({ method, path }) => `${method} ${path}`);
    expect(paths.length).toBeGreaterThan(100);
    for (const known of ['GET /api/posts', 'DELETE /api/admin/team/:id', 'GET /api/sale-queue']) {
      expect(paths).toContain(known);
    }
  });

  it('needs a session', async () => {
    for (const route of closed()) {
      expect({ route, status: (await ask(route, 'id-mira')).status }).toEqual({
        route,
        status: 401,
      });
    }
  });

  it('needs the name of the account, also if only one is signed in', async () => {
    await signIn('mira');
    for (const route of closed()) {
      const { status, body } = await ask(route);
      expect({ route, status, code: body.code }).toEqual({
        route,
        status: 400,
        code: 'account_required',
      });
    }
  });

  it('gives the same refusal for an account that is not signed in and for none at all', async () => {
    await signIn('mira');
    for (const route of closed()) {
      for (const account of ['id-kenji', 'id-nobody', 'id-mira, id-kenji', '__proto__']) {
        const { status, body } = await ask(route, account);
        expect({ route, status, body }).toEqual({
          route,
          status: 403,
          body: {
            error: 'AppError',
            message: 'This account is not signed in here.',
            code: 'account_not_signed_in',
          },
        });
      }
    }
  });

  it('reads the role of the account it names: an admin beside it does not help', async () => {
    await signIn('mira', 'kenji');
    const adminRoutes = closed().filter(({ path }) => /^\/api\/(admin|cache)\//.test(path));
    expect(adminRoutes.length).toBeGreaterThan(9);
    for (const route of adminRoutes) {
      expect((await ask(route, 'id-mira')).status).not.toBe(403);
      expect({ route, status: (await ask(route, 'id-kenji')).status }).toEqual({
        route,
        status: 403,
      });
    }
    // Also when the role changes while they are signed in
    world.members.find(({ id }) => id === 'da-mira').role = 'member';
    expect((await browser.get('/api/admin/settings', 'id-mira')).status).toBe(403);
  });

  it('for the ComfyUI node takes a key only', async () => {
    await signIn('mira');
    for (const route of routesOf(app).filter(isForKeys)) {
      expect((await ask(route, 'id-mira')).status).toBe(401);
    }
  });
});

describe('the list of accounts', () => {
  it('has every account with what the menu shows, in the order they were added', async () => {
    addUser('yuki', 'member', { deviantArtAuthState: 'reauth_required' });
    await signIn('mira', 'kenji');
    await new Promise<void>((done) =>
      store.get(idOf(browser.cookie), (_error, found) => {
        found!.accounts!.push({ userId: 'id-yuki', addedAt: new Date().toISOString() });
        store.set(idOf(browser.cookie), found!, () => done());
      })
    );
    const { body } = await browser.get('/api/auth/session');
    expect(body.accounts).toMatchObject([
      { id: 'id-mira', username: 'mira', isAdmin: true, needsReconnect: false, toReview: 3 },
      { id: 'id-kenji', username: 'kenji', isAdmin: false, needsReconnect: false, toReview: 1 },
      { id: 'id-yuki', username: 'yuki', isAdmin: false, needsReconnect: true },
    ]);
    expect(JSON.stringify(body)).not.toMatch(/token|access/i);
  });

  it('is a 401 when nobody is signed in', async () => {
    expect((await browser.get('/api/auth/session')).status).toBe(401);
  });
});

describe('a login (rules 3 and 4)', () => {
  it('asks DeviantArt with a fresh state and PKCE, and opens the page it started from', async () => {
    visitAs('mira');
    const asked = await browser.startLogin({
      intent: 'sign_in',
      returnTo: '/@Mira/sales?prices=1',
    });
    expect(asked.get('code_challenge_method')).toBe('S256');
    expect(asked.get('code_challenge')).toMatch(/^[\w-]{43}$/);
    const page = await browser.comeBack({ state: asked.get('state')!, code: 'a' });
    expect(page.href).toBe('http://localhost:3000/@Mira/sales?prices=1');
    expect(await browser.accounts()).toEqual(['mira']);
  });

  it('opens Home if the page belongs to another account', async () => {
    visitAs('kenji');
    const page = await browser.login({ intent: 'sign_in', returnTo: '/@mira/sales' });
    expect(page.pathname).toBe('/@kenji/');
  });

  it('adds an account under a new session id, and the old id gives no access', async () => {
    await signIn('mira');
    const before = browser.cookie;
    visitAs('kenji');
    const page = await browser.login({ intent: 'add', returnTo: '/@mira/' });
    expect(page.pathname).toBe('/@kenji/');
    expect(browser.cookie).not.toBe(before);
    expect(await browser.accounts()).toEqual(['mira', 'kenji']);

    for (const path of ['/api/auth/session', '/api/posts']) {
      const answer = await browser.send('GET', path, { account: 'id-mira', cookie: before });
      expect(answer.status).toBe(401);
    }
    // Nor can it be used for another login
    const start = { intent: 'sign_in', returnTo: '/' };
    const answer = await browser.send('POST', '/api/auth/start', { body: start, cookie: before });
    expect(answer.status).toBe(409);
  });

  it('gives the first sign-in a new session id too', async () => {
    await browser.startLogin({ intent: 'sign_in' });
    const planted = browser.cookie;
    await signIn('mira');
    expect(browser.cookie).not.toBe(planted);
  });

  it('takes an answer once', async () => {
    visitAs('mira');
    const state = (await browser.startLogin({ intent: 'sign_in' })).get('state')!;
    const pages = await Promise.all([
      browser.comeBack({ state, code: 'a' }),
      browser.comeBack({ state, code: 'b' }),
    ]);
    expect(pages.map(({ searchParams }) => searchParams.get('error')).sort()).toEqual(
      [null, 'invalid_state'].sort()
    );
    expect(deviantArt.codes).toHaveLength(1);
  });

  it('refuses an answer that nobody here asked for, and keeps the login that is open', async () => {
    visitAs('kenji');
    const state = (await browser.startLogin({ intent: 'sign_in' })).get('state')!;
    for (const query of [
      { code: 'x' },
      { code: 'x', state: 'x' },
      { code: 'x', state: 'x'.repeat(43) },
    ]) {
      const page = await browser.comeBack(query);
      expect(page.searchParams.get('error')).toBe('invalid_state');
    }
    // Somebody else's answer in this browser
    const other = new Browser(base);
    expect((await other.comeBack({ state, code: 'x' })).searchParams.get('error')).toBe(
      'invalid_state'
    );
    expect(deviantArt.codes).toEqual([]);
    expect((await browser.comeBack({ state, code: 'x' })).pathname).toBe('/@kenji/');
  });

  it('refuses an answer after 10 minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    visitAs('mira');
    const state = (await browser.startLogin({ intent: 'sign_in' })).get('state')!;
    vi.setSystemTime(Date.now() + 10 * 60_000 + 1);
    const page = await browser.comeBack({ state, code: 'x' });
    expect(page.searchParams.get('error')).toBe('invalid_state');
    expect(await browser.accounts()).toEqual([]);
  });

  it('reconnects the account it was started for, and no other', async () => {
    world.users[0].deviantArtAuthState = 'reauth_required';
    await signIn('kenji');
    visitAs('mira');
    await browser.login({ intent: 'add' });
    expect(world.spaceOutOverdue).toHaveBeenCalledWith('id-mira');
    world.spaceOutOverdue.mockClear();

    world.users[0].deviantArtAuthState = 'reauth_required';
    const before = { ...world.users[1] };
    const reconnect = {
      intent: 'reconnect',
      accountId: 'id-mira',
      returnTo: '/@mira/posts/failed',
    };
    visitAs('kenji');
    const wrong = await browser.login(reconnect);
    expect(Object.fromEntries(wrong.searchParams)).toEqual({
      error: 'wrong_account',
      intent: 'reconnect',
      accountId: 'id-mira',
      returnTo: '/@mira/posts/failed',
      name: 'kenji',
    });
    expect(world.users[1]).toEqual(before);
    expect(world.users[0].deviantArtAuthState).toBe('reauth_required');
    expect(world.spaceOutOverdue).not.toHaveBeenCalled();

    visitAs('mira');
    expect((await browser.login(reconnect)).pathname).toBe('/@mira/posts/failed');
    expect(world.users[0].deviantArtAuthState).toBe('active');
    expect(world.spaceOutOverdue.mock.calls).toEqual([['id-mira']]);
    expect((await browser.accounts()).sort()).toEqual(['kenji', 'mira']);
  });

  it('replaces the saved tokens and the profile, and ends a refresh that is running', async () => {
    Object.assign(world.users[0], {
      deviantArtAuthState: 'reauth_required',
      authFailureCode: 'invalid_grant',
      refreshLeaseOwner: 'publisher',
      lastRefreshTokenRefresh: new Date(),
    });
    deviantArt.visitor = { userid: 'da-mira', username: 'mira2', usericon: 'https://a.test/m.png' };
    await browser.login();
    expect(world.users[0]).toMatchObject({
      username: 'mira2',
      avatarUrl: 'https://a.test/m.png',
      accessToken: expect.stringMatching(/^access-/),
      refreshToken: expect.stringMatching(/^refresh-/),
      deviantArtAuthState: 'active',
      credentialVersion: 1,
      authFailureCode: null,
      refreshLeaseOwner: null,
      lastRefreshTokenRefresh: null,
    });
    expect(world.users).toHaveLength(2);
  });

  it('counts although the waiting posts could not get new times', async () => {
    world.users[0].deviantArtAuthState = 'reauth_required';
    world.spaceOutOverdue.mockRejectedValue(new Error('Redis is down'));
    await signIn('mira');
    expect(await browser.accounts()).toEqual(['mira']);
  });

  it('cannot be started to reconnect an account that is not signed in here', async () => {
    await signIn('kenji');
    const input = { intent: 'reconnect', accountId: 'id-mira', returnTo: '/' };
    const { status, body } = await browser.post('/api/auth/start', input);
    expect({ status, code: body.code }).toEqual({ status: 403, code: 'account_not_signed_in' });
  });

  it('says so if DeviantArt answers for an account that is already here', async () => {
    await signIn('mira');
    const page = await browser.login({ intent: 'add', returnTo: '/@mira/review' });
    expect(Object.fromEntries(page.searchParams)).toMatchObject({
      error: 'already_added',
      name: 'mira',
      returnTo: '/@mira/review',
    });
    expect(await browser.accounts()).toEqual(['mira']);
  });

  it('keeps the rules for new people: invites and the limit of the server', async () => {
    await signIn('mira');
    visitAs('stranger');
    const error = async () => (await browser.login({ intent: 'add' })).searchParams.get('error');
    expect(await error()).toBe('team_invites_disabled');
    world.settings = { teamInvitesEnabled: true };
    const { env } = await import('./lib/env.js');
    env.MAX_DA_ACCOUNTS = 2;
    expect(await error()).toBe('account_limit_reached');
    env.MAX_DA_ACCOUNTS = 0;
    expect(world.users).toHaveLength(2);

    expect((await browser.login({ intent: 'add' })).pathname).toBe('/@stranger/');
    expect(world.members.at(-1)).toMatchObject({ daUserId: 'da-stranger', role: 'member' });
    expect(await browser.accounts()).toEqual(['mira', 'stranger']);
  });

  it('makes the first person of a server its admin', async () => {
    world.users.length = 0;
    world.members.length = 0;
    await signIn('mira');
    const { body } = await browser.get('/api/auth/session');
    expect(body.accounts).toMatchObject([{ username: 'mira', isAdmin: true }]);
  });

  it('stops at 10 accounts', async () => {
    const names = Array.from({ length: MAX_SESSION_ACCOUNTS }, (_, index) => `artist${index}`);
    for (const name of names) addUser(name);
    await signIn(...names);
    expect(await browser.accounts()).toEqual(names);
    const input = { intent: 'add', returnTo: '/' };
    expect((await browser.post('/api/auth/start', input)).status).toBe(409);
    // The login page has no such check before the visit
    visitAs('kenji');
    const page = await browser.login({ intent: 'sign_in' });
    expect(page.searchParams.get('error')).toBe('too_many_accounts');
    expect(await browser.accounts()).toEqual(names);
  });

  it.each([
    ['access_denied', 'access_denied'],
    ['<script>', 'oauth_failed'],
  ])('ends well when DeviantArt answers with the error %s', async (error, shown) => {
    const state = (await browser.startLogin({ intent: 'sign_in' })).get('state')!;
    expect((await browser.comeBack({ error, state })).searchParams.get('error')).toBe(shown);
  });

  it('ends well when DeviantArt does not say who it was', async () => {
    deviantArt.visitor = null;
    expect((await browser.login()).searchParams.get('error')).toBe('oauth_failed');
  });

  it.each([
    'https://elsewhere.example/',
    '//elsewhere.example/',
    '/\\elsewhere.example/',
    '/\t/elsewhere.example/',
    '/@mira/../..//elsewhere.example',
    'javascript:alert(1)',
    '/api/posts',
    '',
  ])('never leads to %j', async (returnTo) => {
    const { status, body } = await browser.post('/api/auth/start', { intent: 'sign_in', returnTo });
    expect({ status, fields: Object.keys(body.fields) }).toEqual({
      status: 400,
      fields: ['returnTo'],
    });
  });
});

describe('the end of a login of its own (rule 5)', () => {
  it('comes for each account, although a later login renewed the cookie', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    await signIn('mira');
    vi.setSystemTime(Date.now() + 5 * DAY);
    visitAs('kenji');
    await browser.login({ intent: 'add' });
    expect(await browser.accounts()).toEqual(['mira', 'kenji']);

    vi.setSystemTime(Date.now() + 2 * DAY + 1);
    expect(await browser.accounts()).toEqual(['kenji']);
    expect((await browser.get('/api/admin/settings', 'id-mira')).body.code).toBe(
      'account_not_signed_in'
    );
    vi.setSystemTime(Date.now() + 5 * DAY);
    expect(await browser.accounts()).toEqual([]);
  });
});

describe('signing out (rule 8)', () => {
  it('takes out one account, and the next request of another tab notices', async () => {
    await signIn('mira', 'kenji');
    const { body } = await browser.post('/api/auth/sign-out', { accountId: 'id-mira' });
    expect(body.accounts).toMatchObject([{ username: 'kenji' }]);
    expect((await browser.get('/api/admin/settings', 'id-mira')).body.code).toBe(
      'account_not_signed_in'
    );
    expect((await browser.get('/api/admin/settings', 'id-kenji')).body.message).toMatch(/admin/);
  });

  it.each([{ accountId: 'id-mira' }, { all: true }])(
    'ends the session when nobody is left (%j)',
    async (target) => {
      await signIn(...('all' in target ? ['mira', 'kenji'] : ['mira']));
      const id = idOf(browser.cookie);
      expect((await browser.post('/api/auth/sign-out', target)).body).toEqual({ accounts: [] });
      expect(await stored()).not.toHaveProperty(id);
      expect((await browser.get('/api/posts', 'id-mira')).status).toBe(401);
    }
  );

  it('ignores an account that is not signed in here', async () => {
    await signIn('mira');
    const { body } = await browser.post('/api/auth/sign-out', { accountId: 'id-kenji' });
    expect(body.accounts).toHaveLength(1);
  });

  it.each([{}, { all: false }, { all: true, accountId: 'id-mira' }])(
    'needs to know who: %j',
    async (target) => {
      await signIn('mira');
      expect((await browser.post('/api/auth/sign-out', target)).status).toBe(400);
      expect(await browser.accounts()).toEqual(['mira']);
    }
  );

  it('stays while another tab adds an account (rule 4)', async () => {
    await signIn('mira');
    visitAs('kenji');
    deviantArt.meanwhile = async () => {
      addUser('yuki');
      await browser.post('/api/auth/sign-out', { accountId: 'id-mira' });
    };
    // The only account is gone, and with it the session that the login belongs to
    expect((await browser.login({ intent: 'add' })).searchParams.get('error')).toBe(
      'session_ended'
    );
    expect(await browser.accounts()).toEqual([]);

    deviantArt.meanwhile = async () => {};
    await signIn('mira', 'yuki');
    deviantArt.meanwhile = async () => {
      await browser.post('/api/auth/sign-out', { accountId: 'id-mira' });
    };
    visitAs('kenji');
    await browser.login({ intent: 'add' });
    expect(await browser.accounts()).toEqual(['yuki', 'kenji']);
  });

  it('reaches the new session if a login replaced the id on the way', async () => {
    await signIn('mira');
    const before = browser.cookie;
    visitAs('kenji');
    await browser.login({ intent: 'add' });
    const now = browser.cookie;
    const { body } = await browser.send('POST', '/api/auth/sign-out', {
      body: { accountId: 'id-mira' },
      cookie: before,
    });
    // It says nothing about the session it cannot use
    expect(body).toEqual({ accounts: [] });
    expect(browser.cookie).toBe(now);
    expect(await browser.accounts()).toEqual(['kenji']);
  });

  it('wins over a reconnect of the same account', async () => {
    await signIn('mira', 'kenji');
    visitAs('mira');
    deviantArt.meanwhile = async () => {
      await browser.post('/api/auth/sign-out', { accountId: 'id-mira' });
    };
    const input = { intent: 'reconnect', accountId: 'id-mira', returnTo: '/@mira/' };
    expect((await browser.login(input)).pathname).toBe('/@mira/');
    expect(await browser.accounts()).toEqual(['kenji']);
  });

  it('of many accounts at once takes out each', async () => {
    addUser('yuki');
    await signIn('mira', 'kenji', 'yuki');
    await Promise.all(
      ['id-mira', 'id-yuki'].map((accountId) => browser.post('/api/auth/sign-out', { accountId }))
    );
    expect(await browser.accounts()).toEqual(['kenji']);
  });
});

describe('a session of the earlier version', () => {
  const putOld = async (id: string, userId: string) => {
    const old = {
      cookie: { originalMaxAge: 7 * DAY, expires: new Date(Date.now() + 7 * DAY) },
      userId,
      instanceUserRole: 'admin',
      oauthState: 'x',
    };
    await new Promise<void>((done) => store.set(id, old as never, () => done()));
    const { createHmac } = await import('node:crypto');
    const signature = createHmac('sha256', 'test').update(id).digest('base64');
    return `connect.sid=${encodeURIComponent(`s:${id}.${signature.replace(/=+$/, '')}`)}`;
  };

  it('keeps working, is converted once, and loses its role', async () => {
    browser.cookie = await putOld('old', 'id-kenji');
    // What a page sends when it opens
    const answers = await Promise.all([
      browser.get('/api/auth/session'),
      browser.get('/api/admin/settings', 'id-kenji'),
      browser.get('/api/posts', 'id-kenji'),
      browser.get('/api/posts'),
    ]);
    const [session, admin, posts, nobody] = answers.map(({ status }) => status);
    expect([session, admin, nobody]).toEqual([200, 403, 400]);
    // Signed in and past the account check. This test has no posts to give.
    expect([400, 401, 403]).not.toContain(posts);
    const { old } = await stored();
    expect(old).toEqual({
      cookie: expect.anything(),
      accounts: [{ userId: 'id-kenji', addedAt: expect.any(String) }],
    });
    expect(await browser.accounts()).toEqual(['kenji']);
  });

  it('can take more accounts and be signed out', async () => {
    browser.cookie = await putOld('old', 'id-kenji');
    visitAs('mira');
    await browser.login({ intent: 'add' });
    expect(await browser.accounts()).toEqual(['kenji', 'mira']);
    browser.cookie = await putOld('older', 'id-kenji');
    await browser.post('/api/auth/sign-out', { accountId: 'id-kenji' });
    expect(await browser.accounts()).toEqual([]);
  });
});

describe('something of another account (rule 10)', () => {
  it('is named only if that account is signed in here too', async () => {
    const { assertOwner } = await import('./lib/session-accounts.js');
    const accounts = ['id-mira', 'id-kenji'].map((userId) => ({
      userId,
      addedAt: new Date().toISOString(),
    }));
    const ask = (ownerId: string | undefined, req: object = {}) => {
      try {
        assertOwner(
          { user: { id: 'id-mira' }, session: { accounts }, ...req } as never,
          ownerId,
          'No such post'
        );
        return 'ok';
      } catch (error: any) {
        return { status: error.statusCode, ...error.details };
      }
    };
    expect(ask('id-mira')).toBe('ok');
    expect(ask('id-kenji')).toEqual({
      status: 409,
      code: 'other_account',
      accountId: 'id-kenji',
    });
    expect(ask('id-yuki')).toEqual({ status: 404 });
    expect(ask(undefined)).toEqual({ status: 404 });
    // A key knows nothing about the browser it is used in
    expect(ask('id-kenji', { apiKeyAuth: { userId: 'id-mira' } })).toEqual({ status: 404 });
  });
});

describe('pages from elsewhere (rule 11)', () => {
  const allowed = async (origin: string) => {
    const { headers } = await browser.send('OPTIONS', '/api/posts', {
      headers: {
        origin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': ACCOUNT_HEADER,
      },
    });
    return {
      origin: headers.get('access-control-allow-origin'),
      account: headers.get('access-control-allow-headers')?.includes(ACCOUNT_HEADER) ?? false,
    };
  };

  it('cannot name an account, and neither can an extension', async () => {
    const own = 'http://localhost:3000';
    expect(await allowed(own)).toEqual({ origin: own, account: true });
    expect(await allowed('https://elsewhere.example')).toEqual({ origin: null, account: false });
    // The browser helper signs in with its key
    const helper = 'chrome-extension://abc';
    expect(await allowed(helper)).toEqual({ origin: helper, account: false });
  });

  it('cannot sign anybody out with a form', async () => {
    await signIn('mira');
    for (const type of ['text/plain', 'application/x-www-form-urlencoded']) {
      const response = await fetch(`${base}/api/auth/sign-out`, {
        method: 'POST',
        headers: { cookie: browser.cookie, 'content-type': type },
        body: type === 'text/plain' ? '{"all":true}' : 'all=true',
      });
      expect(response.status).toBe(400);
    }
    expect(await browser.accounts()).toEqual(['mira']);
  });
});
