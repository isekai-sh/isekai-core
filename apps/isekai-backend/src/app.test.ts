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

import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import session from 'express-session';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_HEADER } from '@isekai/shared/api';

// The whole API with its real middleware. Only the database is replaced, and no other address
// answers.
const db = vi.hoisted(() => {
  Object.assign(process.env, {
    DATABASE_URL: 'postgresql://127.0.0.1:1/none',
    REDIS_URL: 'redis://127.0.0.1:1',
    DEVIANTART_CLIENT_ID: 'test',
    DEVIANTART_CLIENT_SECRET: 'test',
    DEVIANTART_REDIRECT_URI: 'http://localhost:3000/callback',
    S3_ACCESS_KEY_ID: 'test',
    S3_SECRET_ACCESS_KEY: 'test',
    S3_BUCKET_NAME: 'test',
    S3_PUBLIC_URL: 'http://127.0.0.1:1/files',
    SESSION_SECRET: 'test',
    FRONTEND_URL: 'http://localhost:3000',
  });
  return { user: { findUnique: vi.fn() } };
});
vi.mock('./db/index.js', async (original) => ({ ...(await original<object>()), prisma: db }));

let server: Server;
let base: string;
let cookie: string;

beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { createApp } = await import('./app.js');
  const { env } = await import('./lib/env.js');
  const store = new session.MemoryStore();
  const cookieOptions = { originalMaxAge: 60_000 } as session.Cookie;
  await new Promise((done) =>
    store.set('known', { cookie: cookieOptions, userId: 'artist' } as session.SessionData, done)
  );
  const { createHmac } = await import('node:crypto');
  const signature = createHmac('sha256', env.SESSION_SECRET).update('known').digest('base64');
  cookie = `connect.sid=${encodeURIComponent(`s:known.${signature.replace(/=+$/, '')}`)}`;
  db.user.findUnique.mockResolvedValue({ id: 'artist', username: 'artist' });

  const app = createApp({ sessionStore: store });
  await new Promise<void>((done) => (server = app.listen(0, '127.0.0.1', done)));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
  vi.restoreAllMocks();
});

const get = (path: string, headers: Record<string, string> = {}) =>
  fetch(base + path, { headers: { cookie, [ACCOUNT_HEADER]: 'artist', ...headers } });

describe('the routes of the new pages', () => {
  it.each([
    '/api/posts',
    '/api/posts/counts',
    '/api/home',
    '/api/coming-up',
    '/api/pause',
    '/api/history',
    '/api/sales',
    '/api/connections',
    '/api/agent-requests',
  ])('%s is there, and needs an account', async (path) => {
    expect((await fetch(base + path)).status).toBe(401);
    expect((await get(path)).status).not.toBe(404);
  });

  it.each([
    '/api/dashboard/overview',
    '/api/review',
    '/api/curation',
    '/api/automation-schedule-rules',
    '/api/automation-default-values',
  ])('%s is gone', async (path) => {
    expect((await get(path)).status).toBe(404);
  });
});

describe('answers of the API', () => {
  it.each(['/api/posts', '/api/health', '/api/no-such-route'])(
    'of %s are never kept for another account',
    async (path) => {
      const { headers } = await get(path, { origin: 'http://localhost:3000' });
      expect(headers.get('cache-control')).toBe('no-store');
      const vary = headers.get('vary')?.split(/,\s*/);
      expect(vary).toContain(ACCOUNT_HEADER);
      expect(vary).toContain('Origin');
    }
  );

  it('let only known pages send the account', async () => {
    const ask = (origin: string) =>
      fetch(`${base}/api/posts`, {
        method: 'OPTIONS',
        headers: {
          origin,
          'access-control-request-method': 'POST',
          'access-control-request-headers': ACCOUNT_HEADER,
        },
      });
    const known = await ask('http://localhost:3000');
    expect(known.headers.get('access-control-allow-headers')).toContain(ACCOUNT_HEADER);
    const other = await ask('https://elsewhere.example');
    expect(other.headers.get('access-control-allow-origin')).toBeNull();
  });
});
