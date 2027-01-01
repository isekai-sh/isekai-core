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

import 'express-async-errors';
import type { Server } from 'node:http';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => {
  const table = () => ({
    count: vi.fn(),
    create: vi.fn(),
    createMany: vi.fn(),
    deleteMany: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    findUnique: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  });
  return {
    user: table(),
    instanceUser: table(),
    agentKey: table(),
    agentKeyAccount: table(),
    agentRequest: table(),
    agentActivity: table(),
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  };
});
vi.mock('../db/index.js', () => ({ prisma: db }));
vi.mock('../lib/logger.js', () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));

import { errorHandler } from '../middleware/error.js';
import { agentKeysRouter } from './agent-keys.js';

// The same rules on a real database, with signing in, are in agent-keys.postgres.test.ts
describe('agent keys route', () => {
  let server: Server;
  let url: string;

  const person = (id: string) => ({ id, username: id, avatarUrl: null, deviantartId: `da-${id}` });
  const key = (fields: object = {}) => ({
    id: 'k1',
    userId: 'artist',
    name: 'Agent',
    keyHash: 'the-hash',
    keyPrefix: 'isa_12345678',
    permissions: ['edit'],
    callsPerMinute: 120,
    postsPerDay: 50,
    publishNeedsApproval: true,
    postsUsed: 3,
    postsUsedOn: new Date('2020-01-01'),
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + 1e9),
    lastUsedAt: null,
    revokedAt: null,
    creator: person('artist'),
    accounts: [{ userId: 'artist', optedOutAt: null, user: person('artist') }],
    ...fields,
  });

  async function call(user: string, method: string, path = '', body?: object) {
    const response = await fetch(url + path, {
      method,
      headers: { 'x-user': user, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    const text = await response.text();
    return { code: response.status, body: text ? JSON.parse(text) : null };
  }

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = person(String(req.headers['x-user'])) as never;
      next();
    });
    app.use(agentKeysRouter);
    app.use(errorHandler);
    await new Promise<void>((resolve) => (server = app.listen(0, '127.0.0.1', resolve)));
    url = `http://127.0.0.1:${(server.address() as any).port}`;
  });
  afterAll(() => void server.close());

  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    db.$transaction.mockImplementation((work: any) => work(db));
    db.instanceUser.findUnique.mockImplementation(async ({ where }: any) => ({
      role: where.daUserId === 'da-admin' ? 'admin' : 'member',
    }));
    db.user.count.mockImplementation(async ({ where }: any) => where.id.in.length);
    db.agentKey.create.mockImplementation(async ({ data }: any) => key({ ...data, accounts: [] }));
    db.agentKey.update.mockImplementation(async ({ data }: any) => key(data));
  });

  it('creates a key and answers with it once, without its hash', async () => {
    const settings = { name: ' Agent ', accountIds: ['artist', 'artist'] };
    const { code, body } = await call('artist', 'POST', '', settings);
    expect(code).toBe(201);
    expect(body.key).toMatch(/^isa_[a-f0-9]{64}$/);
    const { data } = db.agentKey.create.mock.calls[0][0];
    expect(data).toMatchObject({
      name: 'Agent',
      permissions: [],
      accounts: { create: [{ userId: 'artist' }] },
    });
    expect(JSON.stringify(data)).not.toContain(body.key);
    expect(JSON.stringify(body)).not.toContain(data.keyHash);
  });

  it.each([
    [403, { accountIds: ['other'] }],
    [403, { publishNeedsApproval: false }],
    [400, { expiresAt: '2020-01-01T00:00:00Z' }],
    [400, { expiresAt: '2999-01-01T00:00:00Z' }],
    [400, { permissions: ['admin'] }],
  ])('answers %i to a member who asks for %j', async (status, settings) => {
    const body = { name: 'x', accountIds: ['artist'], ...settings };
    expect((await call('artist', 'POST', '', body)).code).toBe(status);
    expect(db.agentKey.create).not.toHaveBeenCalled();
  });

  it('refuses an account that does not exist', async () => {
    db.user.count.mockResolvedValue(0);
    const body = { name: 'x', accountIds: ['gone'] };
    expect((await call('admin', 'POST', '', body)).code).toBe(400);
  });

  it('lists own keys for a member and all for an admin', async () => {
    db.agentKey.findMany.mockResolvedValue([key(), key({ expiresAt: new Date(0) })]);
    db.user.findMany.mockResolvedValue([person('artist')]);
    const { body } = await call('artist', 'GET');
    expect(body.keys).toMatchObject([{ state: 'active', postsUsedToday: 0 }, { state: 'expired' }]);
    expect(JSON.stringify(body)).not.toContain('the-hash');
    await call('admin', 'GET');
    expect(db.agentKey.findMany.mock.calls.map(([query]) => query.where)).toEqual([
      { userId: 'artist' },
      {},
    ]);

    await call('artist', 'GET', '/accounts');
    await call('admin', 'GET', '/accounts');
    expect(db.user.findMany.mock.calls.map(([query]) => query.where)).toEqual([
      { id: 'artist' },
      {},
    ]);
  });

  it('shows covered artists a key without its other accounts', async () => {
    db.agentKey.findMany.mockResolvedValue([key({ creator: person('admin') })]);
    const { body } = await call('artist', 'GET', '/covering');
    expect(body.keys[0]).not.toHaveProperty('accounts');
    expect(body.keys[0]).not.toHaveProperty('keyPrefix');
  });

  it('changes only what is sent, and cancels requests that lost their access', async () => {
    db.agentKey.findUnique.mockResolvedValue(key());
    await call('artist', 'PATCH', '/k1', { name: 'New' });
    const { data } = db.agentKey.update.mock.calls[0][0];
    expect(JSON.parse(JSON.stringify(data))).toEqual({ name: 'New' });
    expect(db.agentRequest.updateMany).not.toHaveBeenCalled();

    await call('artist', 'PATCH', '/k1', { permissions: ['edit'], accountIds: ['artist'] });
    expect(db.agentRequest.updateMany.mock.calls.map(([query]) => query.where)).toEqual([
      { keyId: 'k1', userId: { notIn: ['artist'] }, state: 'waiting' },
      { keyId: 'k1', kind: 'publish_now', state: 'waiting' },
    ]);
  });

  it('does not change or revoke the key of someone else', async () => {
    db.agentKey.findUnique.mockResolvedValue(key());
    expect((await call('other', 'PATCH', '/k1', { name: 'x' })).code).toBe(404);
    expect((await call('other', 'DELETE', '/k1')).code).toBe(404);
    expect(db.agentKey.update).not.toHaveBeenCalled();
    expect((await call('admin', 'DELETE', '/k1')).code).toBe(204);
  });

  it('does not change a revoked key or bring back an artist who left', async () => {
    db.agentKey.findUnique.mockResolvedValueOnce(key({ revokedAt: new Date() }));
    expect((await call('artist', 'PATCH', '/k1', { name: 'x' })).code).toBe(409);

    const left = { userId: 'artist', optedOutAt: new Date(), user: person('artist') };
    const fields = { userId: 'admin', creator: person('admin'), accounts: [left] };
    db.agentKey.findUnique.mockResolvedValueOnce(key(fields));
    const { code, body } = await call('admin', 'PATCH', '/k1', { accountIds: ['artist'] });
    expect(code).toBe(409);
    expect(body.message).toMatch(/artist removed their account/);
  });

  it('lets an artist leave the key of someone else, but not their own', async () => {
    db.agentKey.findFirst.mockResolvedValueOnce(null);
    expect((await call('artist', 'DELETE', '/k1/accounts/me')).code).toBe(404);
    db.agentKey.findFirst.mockResolvedValueOnce(key());
    expect((await call('artist', 'DELETE', '/k1/accounts/me')).code).toBe(400);
    expect(db.agentKeyAccount.updateMany).not.toHaveBeenCalled();

    db.agentKey.findFirst.mockResolvedValueOnce(key({ userId: 'admin' }));
    expect((await call('artist', 'DELETE', '/k1/accounts/me')).code).toBe(204);
    expect(db.agentKeyAccount.updateMany).toHaveBeenCalledOnce();
    expect(db.agentRequest.updateMany.mock.calls[0][0].where).toMatchObject({ userId: 'artist' });
  });

  it('shows a covered artist only their part of the activity', async () => {
    const entry = (id: string) => ({
      userId: id,
      user: person(id),
      postIds: [`post-${id}`],
      refusedPostIds: [],
    });
    const row = { id: 'a1', tool: 't', result: 'partial', message: 'about other' };
    db.agentKey.findUnique.mockResolvedValue(key({ userId: 'admin' }));
    db.agentActivity.findMany.mockResolvedValue([
      { ...row, createdAt: new Date(), accounts: [entry('artist'), entry('other')] },
    ]);

    db.agentKey.count.mockResolvedValue(0);
    db.agentActivity.count.mockResolvedValue(0);
    expect((await call('artist', 'GET', '/k1/activity')).code).toBe(404);

    db.agentKey.count.mockResolvedValue(1);
    const mine = (await call('artist', 'GET', '/k1/activity')).body;
    expect(mine.activity[0]).toMatchObject({ result: null, message: null });
    expect(JSON.stringify(mine)).not.toContain('other');
    const all = (await call('admin', 'GET', '/k1/activity')).body;
    expect(all.activity[0].accounts).toHaveLength(2);
  });
});
