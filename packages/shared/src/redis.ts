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

import { Redis, type RedisOptions } from 'ioredis';

/** How long a request waits for one answer from Redis. */
const COMMAND_TIMEOUT_MS = 2_000;
const MAX_RECONNECT_DELAY_MS = 2_000;

/** Connect, keep trying for as long as it takes, and log an outage once instead of every try. */
function connect(name: string, url: string, options: RedisOptions) {
  const redis = new Redis(url, {
    retryStrategy: (tries) => Math.min(tries * 200, MAX_RECONNECT_DELAY_MS),
    keepAlive: 30_000,
    // Accept self-signed certificates for internal Redis
    tls: url.startsWith('rediss://') ? { rejectUnauthorized: false } : undefined,
    ...options,
  });

  let isDown = false;
  const reportDown = (reason: string) => {
    if (isDown) return;
    isDown = true;
    console.error(`[Redis] ${name}: no connection, trying again: ${reason}`);
  };
  redis.on('error', (error: Error & { code?: string }) =>
    reportDown(error.message || error.code || 'unknown error')
  );
  redis.on('ready', () => {
    if (isDown) console.log(`[Redis] ${name}: connected again`);
    isDown = false;
  });
  return { redis, reportDown };
}

/**
 * A connection for work that somebody waits for, such as an HTTP request. Without Redis its
 * commands fail at once, and one that gets no answer fails after two seconds. Nothing is kept
 * to run later: by then the caller was told that it failed.
 *
 * Not for BullMQ workers, which need `createQueueRedis`.
 */
export function createRequestRedis(name: string, url: string): Redis {
  const { redis, reportDown } = connect(name, url, {
    commandTimeout: COMMAND_TIMEOUT_MS,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
  });

  // A server that stopped answering looks connected, so every command would wait in full.
  // After a new connection they fail at once until it answers again.
  const sendCommand = redis.sendCommand.bind(redis);
  redis.sendCommand = (command, stream) => {
    const result = sendCommand(command, stream) as Promise<unknown>;
    result.catch((error: Error) => {
      if (error.message !== 'Command timed out' || redis.status !== 'ready') return;
      reportDown('it does not answer');
      redis.disconnect(true);
    });
    return result;
  };
  return redis;
}

/**
 * A connection for BullMQ workers and the jobs they run. Its commands wait for Redis to come
 * back, however long that takes, so a job continues after an outage instead of failing.
 */
export function createQueueRedis(name: string, url: string): Redis {
  return connect(name, url, { maxRetriesPerRequest: null }).redis;
}

/** Close a connection, also one that is down. */
export async function closeRedis(redis: Redis): Promise<void> {
  if (redis.status === 'end') return;
  if (redis.status === 'ready') await redis.quit();
  else redis.disconnect();
}

/** Fails if Redis does not answer. The command is not queued while there is no connection. */
export async function pingRedis(redis: Redis): Promise<void> {
  if (redis.status !== 'ready') throw new Error(`Redis connection is ${redis.status}`);
  await redis.ping();
}

/** True if a command failed because Redis could not be reached, not because of its answer. */
export function isRedisUnavailable(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === 'MaxRetriesPerRequestError' ||
    /^(Command timed out|Command aborted due to connection close|Connection is closed|Stream isn't writeable)/.test(
      error.message
    )
  );
}

/**
 * Listener for the `error` event of BullMQ queues and workers. They repeat every failed try to
 * connect, which the connection itself already logs once.
 */
export function logQueueError(name: string) {
  return (error: Error & { syscall?: string }) => {
    if (isRedisUnavailable(error) || error.syscall) return;
    console.error(`[${name}] Queue error:`, error);
  };
}
