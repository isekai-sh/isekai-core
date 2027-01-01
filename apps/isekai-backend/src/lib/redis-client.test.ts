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

const connection = vi.hoisted(() => ({
  status: 'ready',
  ping: vi.fn(),
  quit: vi.fn(),
  once: vi.fn(),
}));
const createRequestRedis = vi.hoisted(() => vi.fn(() => connection));
vi.mock('@isekai/shared/redis', () => ({
  createRequestRedis,
  closeRedis: () => connection.quit(),
}));

import { RedisClientManager } from './redis-client.js';

describe('RedisClientManager', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    connection.status = 'ready';
    vi.stubEnv('REDIS_URL', 'redis://localhost:6379');
  });
  afterEach(async () => {
    await RedisClientManager.close();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('uses one connection for everything', async () => {
    expect(RedisClientManager.getConnection()).toBe(connection);
    expect(await RedisClientManager.getClient()).toBe(connection);
    expect(createRequestRedis).toHaveBeenCalledTimes(1);
  });

  it('keeps an outage at the start from sticking', async () => {
    connection.status = 'reconnecting';
    expect(await RedisClientManager.getClient()).toBeNull();
    expect(RedisClientManager.isAvailable()).toBe(false);
    expect(await RedisClientManager.getLatency()).toBeNull();

    connection.status = 'ready';
    expect(await RedisClientManager.getClient()).toBe(connection);
    expect(RedisClientManager.isAvailable()).toBe(true);
    expect(createRequestRedis).toHaveBeenCalledTimes(1);
  });

  it('stops waiting for a connection after the given time', async () => {
    vi.useFakeTimers();
    connection.status = 'connecting';
    const waited = vi.fn();
    void RedisClientManager.waitUntilReady(5_000).then(waited);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(waited).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(waited).toHaveBeenCalled();
  });

  it('measures the latency, and has none when Redis does not answer', async () => {
    connection.ping.mockResolvedValueOnce('PONG');
    expect(await RedisClientManager.getLatency()).toBeGreaterThanOrEqual(0);
    connection.ping.mockRejectedValueOnce(new Error('Command timed out'));
    expect(await RedisClientManager.getLatency()).toBeNull();
  });

  it('closes the connection and can make a new one', async () => {
    RedisClientManager.getConnection();
    await RedisClientManager.close();
    expect(connection.quit).toHaveBeenCalledTimes(1);
    RedisClientManager.getConnection();
    expect(createRequestRedis).toHaveBeenCalledTimes(2);
  });

  it('needs REDIS_URL', async () => {
    vi.stubEnv('REDIS_URL', '');
    expect(() => RedisClientManager.getConnection()).toThrow('REDIS_URL is required');
    expect(await RedisClientManager.getClient()).toBeNull();
  });
});
