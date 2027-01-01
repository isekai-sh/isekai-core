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

import express from 'express';
import type { Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ authenticate: vi.fn() }));
vi.mock('../lib/agent-access.js', () => ({ authenticateAgent: mocks.authenticate }));
vi.mock('../lib/redis-client.js', () => ({
  RedisClientManager: { getConnection: () => ({ call: async () => 'sha' }) },
}));

import { agentAuthMiddleware } from './agent-auth.js';

let server: Server;
let url: string;
const call = (authorization?: string) =>
  fetch(url, { headers: authorization ? { authorization } : {} });

beforeAll(async () => {
  const app = express();
  app.get('/', agentAuthMiddleware, (req, res) => void res.json(req.agent));
  await new Promise<void>((resolve) => (server = app.listen(0, '127.0.0.1', resolve)));
  url = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(() => void server.close());
beforeEach(() => {
  mocks.authenticate.mockImplementation(async (key) => (key === 'good' ? { keyId: 'k' } : null));
});

it('reads the key from the Authorization header', async () => {
  expect(await (await call('Bearer good')).json()).toEqual({ keyId: 'k' });
  expect((await call('bearer good')).status).toBe(200);
  expect((await call('Basic good')).status).toBe(401);
});

it('slows down an address that keeps failing, but not a working key behind it', async () => {
  const codes = [];
  for (let i = 0; i < 31; i++) codes.push((await call('Bearer bad')).status);
  expect(codes[0]).toBe(401);
  expect(codes.at(-1)).toBe(429);
  expect((await call('Bearer good')).status).toBe(200);
});
