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

import type { Redis } from 'ioredis';
import { closeRedis, createRequestRedis } from '@isekai/shared/redis';

/**
 * The API's one Redis connection, for sessions, rate limits, the cache and adding jobs.
 *
 * It reconnects by itself for as long as it takes. Until then its commands fail at once, and the
 * error handler answers those requests with a 503.
 */
export class RedisClientManager {
  private static instance: Redis | null = null;

  /** The connection, connected or not. */
  static getConnection(): Redis {
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL is required');
    this.instance ??= createRequestRedis('API', url);
    return this.instance;
  }

  /** The connection if Redis can be used right now, for work that can go on without it. */
  static async getClient(): Promise<Redis | null> {
    if (!process.env.REDIS_URL) return null;
    const redis = this.getConnection();
    return redis.status === 'ready' ? redis : null;
  }

  /** Give a new connection some time. Gives up quietly, as it may still come up later. */
  static async waitUntilReady(timeoutMs: number): Promise<void> {
    const redis = this.getConnection();
    if (redis.status === 'ready') return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      redis.once('ready', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  static isAvailable(): boolean {
    return this.instance?.status === 'ready';
  }

  static getStatus(): string {
    return this.instance?.status ?? 'unavailable';
  }

  /** Time Redis takes to answer, in ms, or null if it does not. */
  static async getLatency(): Promise<number | null> {
    try {
      const redis = await this.getClient();
      if (!redis) return null;
      const start = Date.now();
      await redis.ping();
      return Date.now() - start;
    } catch {
      return null;
    }
  }

  static async close(): Promise<void> {
    const redis = this.instance;
    this.instance = null;
    if (redis) await closeRedis(redis);
  }
}
