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
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import session from 'express-session';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

vi.mock('./db/index.js', () => ({ prisma: { $queryRaw: async () => [1] } }));

// Nothing listens on this port
process.env.REDIS_URL = 'redis://127.0.0.1:1';

let server: Server;
let base: string;

beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { createSessionStore } = await import('./lib/session-store.js');
  const { healthRouter } = await import('./routes/health.js');
  const { limitPosts } = await import('./middleware/rate-limit.js');
  const { scheduleDeviation } = await import('./queues/deviation-publisher.js');
  const { errorHandler } = await import('./middleware/error.js');

  const app = express();
  app.use('/api', healthRouter);
  app.post('/add-job', async (_req, res) => {
    await scheduleDeviation('post', 'user', new Date());
    res.json({});
  });
  app.post('/limited', async (_req, res) => {
    await limitPosts('user');
    res.json({});
  });
  app.use(
    session({
      store: await createSessionStore(),
      secret: 'test',
      genid: () => 'known',
      resave: false,
      saveUninitialized: false,
    })
  );
  app.get('/session', (_req, res) => void res.json({}));
  app.use(errorHandler);
  await new Promise<void>((resolve) => (server = app.listen(0, '127.0.0.1', resolve)));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  const { closeProducerQueues } = await import('./queues/queue.js');
  const { RedisClientManager } = await import('./lib/redis-client.js');
  await closeProducerQueues();
  await RedisClientManager.close();
  server.close();
  vi.restoreAllMocks();
});

// `test` signs "known" to this
const cookie = async () => {
  const { createHmac } = await import('node:crypto');
  const signature = createHmac('sha256', 'test')
    .update('known')
    .digest('base64')
    .replace(/=+$/, '');
  return `connect.sid=${encodeURIComponent(`s:known.${signature}`)}`;
};

it.each([
  ['a request with a session', 'GET', '/session'],
  ['a request that adds a job', 'POST', '/add-job'],
  ['a request with a shared rate limit', 'POST', '/limited'],
])('answers %s with a 503 when Redis is down', async (_what, method, path) => {
  const response = await fetch(base + path, {
    method,
    headers: { cookie: await cookie() },
    signal: AbortSignal.timeout(3_000),
  });
  expect(response.status).toBe(503);
  expect(response.headers.get('retry-after')).toBe('10');
  expect(await response.json()).toEqual({
    error: 'Service Unavailable',
    message: expect.stringContaining('try again'),
    code: 'unavailable',
  });
});

it('stays healthy, but is not ready', async () => {
  const health = await fetch(`${base}/api/health`);
  expect(health.status).toBe(200);
  expect(await health.json()).toMatchObject({ status: 'healthy', service: 'isekai-backend' });

  const ready = await fetch(`${base}/api/ready`);
  expect(ready.status).toBe(503);
  expect(await ready.json()).toMatchObject({ checks: { database: true, redis: false } });
});
