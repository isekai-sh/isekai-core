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

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const table = () => ({
    count: vi.fn(),
    delete: vi.fn(),
    deleteMany: vi.fn(),
    findMany: vi.fn(),
  });
  const tables: Record<string, ReturnType<typeof table>> = {};
  const queryRaw = vi.fn();
  const transaction = vi.fn();
  const prisma: any = new Proxy(
    {},
    {
      get: (_target, name: string) =>
        ({ $queryRaw: queryRaw, $transaction: transaction })[name] ?? (tables[name] ??= table()),
    }
  );
  return {
    prisma,
    queryRaw,
    transaction,
    deletePosts: vi.fn(),
    cancelPost: vi.fn(),
    cancelRun: vi.fn(),
    getRedis: vi.fn(),
  };
});
vi.mock('../db/index.js', () => ({ prisma: mocks.prisma }));
vi.mock('@isekai/shared/storage', () => ({ deletePosts: mocks.deletePosts }));
vi.mock('../queues/deviation-publisher.js', () => ({ cancelScheduledDeviation: mocks.cancelPost }));
vi.mock('../queues/generation.js', () => ({ cancelGenerationRun: mocks.cancelRun }));
vi.mock('./redis-client.js', () => ({ RedisClientManager: { getClient: mocks.getRedis } }));
vi.mock('./logger.js', () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));

import { logger } from './logger.js';
import { countMayBeLivePosts, removeMember } from './user-cleanup.js';

// That every record goes, or none, is tested on a real database in data-safety.postgres.test.ts
describe('removing a member', () => {
  const { prisma } = mocks;
  const member = { id: 'm1', daUserId: 'da-1' };
  const addedAt = new Date().toISOString();
  const sessions: Record<string, object> = {
    old: { userId: 'u1' },
    alone: { accounts: [{ userId: 'u1', addedAt }] },
    shared: {
      accounts: [
        { userId: 'u1', addedAt },
        { userId: 'u2', addedAt },
      ],
    },
    other: { accounts: [{ userId: 'u2', addedAt }] },
  };
  const sessionStore = {
    all: vi.fn((done) =>
      done(
        null,
        Object.entries(sessions).map(([id, session]) => ({ id, ...session }))
      )
    ),
    get: vi.fn((id, done) => done(null, structuredClone(sessions[id]))),
    set: vi.fn((_id, _session, done) => done()),
    destroy: vi.fn((_id, done) => done()),
  };
  const remove = (isWarned = false) =>
    removeMember(member, { isWarned, sessionStore: sessionStore as never });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.transaction.mockImplementation((work: any) => work(prisma));
    mocks.queryRaw.mockResolvedValue([{ id: 'u1' }]);
    mocks.deletePosts.mockResolvedValue({ postIds: [], files: 4 });
    mocks.cancelPost.mockResolvedValue(true);
    mocks.cancelRun.mockResolvedValue(true);
    mocks.getRedis.mockResolvedValue({
      keys: vi.fn().mockResolvedValue(['key']),
      del: vi.fn().mockResolvedValue(1),
    });
    prisma.deviation.count.mockResolvedValue(0);
    prisma.deviation.findMany.mockResolvedValue([{ id: 'p1' }]);
    prisma.generationRun.findMany.mockResolvedValue([{ id: 'r1' }]);
    prisma.instanceUser.deleteMany.mockResolvedValue({ count: 1 });
  });

  it('cancels jobs by post and run, and signs only that member out of every session', async () => {
    expect(await remove()).toEqual({
      userId: 'u1',
      jobsCancelled: 2,
      filesQueued: 4,
      cacheKeysDeleted: 5,
    });
    expect(mocks.cancelPost).toHaveBeenCalledWith('p1');
    expect(mocks.cancelRun).toHaveBeenCalledWith('r1');
    expect(sessionStore.destroy.mock.calls.map(([id]) => id)).toEqual(['old', 'alone']);
    expect(sessionStore.set.mock.calls.map(([id, session]) => [id, session])).toEqual([
      ['shared', { accounts: [{ userId: 'u2', addedAt }] }],
    ]);
  });

  it('is done even if Redis is down afterwards', async () => {
    mocks.cancelPost.mockRejectedValue(new Error('down'));
    mocks.cancelRun.mockRejectedValue(new Error('down'));
    mocks.getRedis.mockRejectedValue(new Error('down'));
    sessionStore.all.mockImplementationOnce((done) => done(new Error('down')));

    expect(await remove()).toMatchObject({ jobsCancelled: 0, cacheKeysDeleted: 0 });
    expect(logger.error).toHaveBeenCalledTimes(2);
  });

  it('touches nothing outside the database if the records could not be removed', async () => {
    mocks.transaction.mockRejectedValue(new Error('Connection lost'));
    await expect(remove()).rejects.toThrow('Connection lost');
    expect(mocks.transaction).toHaveBeenCalledOnce();
    expect(mocks.cancelPost).not.toHaveBeenCalled();
    expect(sessionStore.destroy).not.toHaveBeenCalled();
  });

  it('tries again after a deadlock, three times at most', async () => {
    const deadlock = Object.assign(new Error('deadlock detected'), { code: 'P2034' });
    mocks.transaction.mockRejectedValueOnce(deadlock);
    expect(await remove()).toMatchObject({ userId: 'u1' });

    mocks.transaction.mockClear().mockRejectedValue(deadlock);
    await expect(remove()).rejects.toThrow('deadlock');
    expect(mocks.transaction).toHaveBeenCalledTimes(3);
  });

  it('only removes the access of a member who never had an account', async () => {
    mocks.queryRaw.mockResolvedValue([]);
    expect(await remove()).toBeNull();
    expect(prisma.instanceUser.deleteMany).toHaveBeenCalledOnce();
    expect(prisma.user.delete).not.toHaveBeenCalled();
  });

  it('refuses someone who became an admin meanwhile', async () => {
    prisma.instanceUser.deleteMany.mockResolvedValue({ count: 0 });
    await expect(remove()).rejects.toMatchObject({ statusCode: 409 });
  });

  it('refuses posts that are being published, also with a warning', async () => {
    prisma.deviation.count.mockResolvedValueOnce(3).mockResolvedValueOnce(1);
    await expect(remove(true)).rejects.toThrow('2 posts being published right now');
  });

  it('needs the warning for posts that may already be live', async () => {
    prisma.deviation.count.mockResolvedValue(1);
    await expect(remove()).rejects.toThrow('1 post that may already be live');
    expect(await remove(true)).not.toBeNull();
  });

  it('counts posts that may already be live by account', async () => {
    prisma.user.findMany.mockResolvedValue([{ deviantartId: 'da-1', _count: { deviations: 2 } }]);
    expect(await countMayBeLivePosts()).toEqual(new Map([['da-1', 2]]));
  });
});
