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

import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Redis } from 'ioredis';
import { closeRedis, createQueueRedis, createRequestRedis, isRedisUnavailable } from './redis.js';

/** Just enough of a Redis server for ioredis to connect and get answers. */
class FakeRedis {
  private server?: Server;
  private sockets = new Set<Socket>();
  port = 0;
  isAnswering = true;

  async start(): Promise<void> {
    const server = createServer((socket) => {
      this.sockets.add(socket);
      socket.on('error', () => {});
      socket.on('data', (data) => {
        if (!this.isAnswering) return;
        for (const command of data
          .toString()
          .split(/^\*\d+\r\n/m)
          .slice(1)) {
          const isInfo = /\r\ninfo\r\n/i.test(command);
          socket.write(isInfo ? '$19\r\nredis_version:7.0.0\r\n' : '+OK\r\n');
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(this.port, '127.0.0.1', resolve));
    this.port = (server.address() as { port: number }).port;
    this.server = server;
  }

  async stop(): Promise<void> {
    const { server } = this;
    this.server = undefined;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    if (server) await new Promise((resolve) => server.close(resolve));
  }
}

const fake = new FakeRedis();
let redis: Redis;
let log: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;

const url = () => `redis://127.0.0.1:${fake.port}`;
const ready = (connection: Redis) =>
  vi.waitFor(() => expect(connection.status).toBe('ready'), { timeout: 5_000 });
const failure = (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    (reason: unknown) => reason
  );

beforeEach(async () => {
  log = vi.spyOn(console, 'log').mockImplementation(() => {});
  error = vi.spyOn(console, 'error').mockImplementation(() => {});
  fake.isAnswering = true;
  await fake.start();
});

afterEach(async () => {
  redis.disconnect();
  await fake.stop();
  vi.restoreAllMocks();
});

describe('a connection for requests', () => {
  it('fails at once without Redis and recovers by itself', async () => {
    redis = createRequestRedis('Test', url());
    await ready(redis);
    await fake.stop();
    await vi.waitFor(() => expect(redis.status).not.toBe('ready'));

    const start = Date.now();
    const reason = await failure(redis.get('key'));
    expect(isRedisUnavailable(reason)).toBe(true);
    expect(Date.now() - start).toBeLessThan(500);

    // Tries again and again, but says so once
    await vi.waitFor(() => expect(error).toHaveBeenCalled(), { timeout: 3_000 });
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(error).toHaveBeenCalledTimes(1);

    await fake.start();
    await ready(redis);
    await expect(redis.get('key')).resolves.toBe('OK');
    expect(log).toHaveBeenCalledWith('[Redis] Test: connected again');
  });

  it('comes up later when Redis is down at the start', async () => {
    await fake.stop();
    redis = createRequestRedis('Test', url());
    expect(isRedisUnavailable(await failure(redis.get('key')))).toBe(true);

    await fake.start();
    await ready(redis);
    await expect(redis.get('key')).resolves.toBe('OK');
  });

  it('waits two seconds once for a server that stopped answering, then fails at once', async () => {
    redis = createRequestRedis('Test', url());
    await ready(redis);
    fake.isAnswering = false;

    expect(isRedisUnavailable(await failure(redis.get('key')))).toBe(true);
    const start = Date.now();
    expect(isRedisUnavailable(await failure(redis.get('key')))).toBe(true);
    expect(Date.now() - start).toBeLessThan(500);
  });
});

it('keeps the commands of workers until Redis is back', async () => {
  redis = createQueueRedis('Test', url());
  await ready(redis);
  await fake.stop();
  await vi.waitFor(() => expect(redis.status).not.toBe('ready'));
  const answer = redis.get('key');

  await fake.start();
  await expect(answer).resolves.toBe('OK');
});

it('closes a connection that is down', async () => {
  await fake.stop();
  redis = createRequestRedis('Test', url());
  await closeRedis(redis);
  await vi.waitFor(() => expect(redis.status).toBe('end'));
});

it('does not take an answer of Redis for an outage', () => {
  expect(isRedisUnavailable(new Error('WRONGTYPE Operation against a key'))).toBe(false);
  expect(isRedisUnavailable(new Error('connect ECONNREFUSED'))).toBe(false); // Postgres, for one
});
