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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RedisStore from 'connect-redis';

const redis = vi.hoisted(() => ({ status: 'reconnecting', quit: vi.fn(), disconnect: vi.fn() }));
const poolEnd = vi.hoisted(() => vi.fn());
vi.mock('@isekai/shared/redis', () => ({
  createRequestRedis: () => redis,
  closeRedis: async () => redis.disconnect(),
}));
vi.mock('pg', async (importOriginal) => {
  const pg = await importOriginal<typeof import('pg')>();
  return {
    ...pg,
    Pool: class extends pg.Pool {
      end = poolEnd;
    },
  };
});

import { closeSessionStore, createSessionStore } from './session-store.js';

describe('session store', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('REDIS_URL', 'redis://localhost:6379');
    vi.stubEnv('DATABASE_URL', 'postgresql://user:pass@localhost:5432/test');
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each([undefined, 'redis'])(
    'stays with Redis while it is down (SESSION_STORE=%s)',
    async (choice) => {
      vi.stubEnv('SESSION_STORE', choice);
      const store = await createSessionStore();
      expect(store).toBeInstanceOf(RedisStore);

      await closeSessionStore(store);
      expect(redis.disconnect).toHaveBeenCalledTimes(1);
    }
  );

  it.each(['postgres', 'PostgreSQL'])('uses Postgres with SESSION_STORE=%s', async (choice) => {
    vi.stubEnv('SESSION_STORE', choice);
    const store = await createSessionStore();
    expect(store).not.toBeInstanceOf(RedisStore);

    await closeSessionStore(store);
    expect(poolEnd).toHaveBeenCalledTimes(1);
    expect(redis.disconnect).not.toHaveBeenCalled();
  });

  it('says which setting is missing', async () => {
    vi.stubEnv('DATABASE_URL', '');
    vi.stubEnv('SESSION_STORE', 'postgres');
    await expect(createSessionStore()).rejects.toThrow('DATABASE_URL is required');

    vi.stubEnv('REDIS_URL', '');
    vi.stubEnv('SESSION_STORE', '');
    await expect(createSessionStore()).rejects.toThrow('REDIS_URL is required');
  });
});
