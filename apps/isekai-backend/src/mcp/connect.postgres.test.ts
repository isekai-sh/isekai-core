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

/**
 * Connecting an agent as docs/mcp.md says, on the whole API: a person makes a key in the app, the
 * official client calls /mcp with it, and the person ends it. Also holds the guide to what the
 * server really offers. Needs an empty, migrated database and a Redis in
 * INTEGRATION_DATABASE_URL and INTEGRATION_REDIS_URL; it is skipped without them.
 */

import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { ACCOUNT_HEADER } from '@isekai/shared/api';
import session from 'express-session';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const isConfigured = vi.hoisted(() => {
  const { INTEGRATION_DATABASE_URL, INTEGRATION_REDIS_URL } = process.env;
  if (!INTEGRATION_DATABASE_URL || !INTEGRATION_REDIS_URL) return false;
  Object.assign(process.env, {
    DATABASE_URL: INTEGRATION_DATABASE_URL,
    REDIS_URL: INTEGRATION_REDIS_URL,
    TZ: 'Asia/Jakarta',
    DEVIANTART_CLIENT_ID: 'test',
    DEVIANTART_CLIENT_SECRET: 'test',
    DEVIANTART_REDIRECT_URI: 'http://localhost:3000/callback',
    S3_ACCESS_KEY_ID: 'test',
    S3_SECRET_ACCESS_KEY: 'test',
    S3_BUCKET_NAME: 'test',
    S3_PUBLIC_URL: 'http://127.0.0.1:1/files',
    SESSION_SECRET: 'test',
    FRONTEND_URL: 'http://localhost:3000',
    MCP_ALLOWED_HOSTS: 'art.home.example',
    METRICS_ENABLED: 'false',
  });
  return true;
});

describe.skipIf(!isConfigured)('connecting an agent', () => {
  let prisma: any;
  let server: Server;
  let port: number;
  let base: string;
  let cookie: string;
  let closeQueues: () => Promise<unknown>;
  const clients: Client[] = [];

  /** What the signed-in artist does in the app. */
  const inApp = (method: string, path: string, body?: object) =>
    fetch(`${base}/api/agent-keys${path}`, {
      method,
      headers: { cookie, [ACCOUNT_HEADER]: 'artist', 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    });

  async function connect(key: string) {
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${key}` } },
      })
    );
    clients.push(client);
    return client;
  }

  /** The status of a request to /mcp that names this server by `host`. */
  const statusFor = (headers: Record<string, string>) =>
    new Promise<number>((resolve, reject) => {
      request({ host: '127.0.0.1', port, path: '/mcp', method: 'POST', headers }, (response) => {
        response.resume();
        resolve(response.statusCode!);
      })
        .on('error', reject)
        .end('{}');
    });

  beforeAll(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { createApp } = await import('../app.js');
    ({ prisma } = await import('../db/index.js'));
    ({ closeProducerQueues: closeQueues } = await import('../queues/queue.js'));
    await prisma.$executeRawUnsafe('TRUNCATE users, instance_users CASCADE');
    await prisma.user.create({
      data: {
        id: 'artist',
        deviantartId: 'da-artist',
        username: 'mira',
        accessToken: 'token',
        refreshToken: 'token',
        tokenExpiresAt: new Date(Date.now() + 86_400_000),
        refreshTokenExpiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    await prisma.instanceUser.create({
      data: { daUserId: 'da-artist', daUsername: 'mira', role: 'member' },
    });

    const store = new session.MemoryStore();
    await new Promise((done) =>
      store.set(
        'known',
        {
          cookie: { originalMaxAge: 60_000 } as session.Cookie,
          accounts: [{ userId: 'artist', addedAt: new Date().toISOString() }],
        } as unknown as session.SessionData,
        done
      )
    );
    const signature = createHmac('sha256', 'test').update('known').digest('base64');
    cookie = `connect.sid=${encodeURIComponent(`s:known.${signature.replace(/=+$/, '')}`)}`;

    const app = createApp({ sessionStore: store });
    await new Promise<void>((done) => (server = app.listen(0, '127.0.0.1', done)));
    port = (server.address() as AddressInfo).port;
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await Promise.all(clients.map((client) => client.close()));
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await prisma.$executeRawUnsafe('TRUNCATE users, instance_users CASCADE');
    await closeQueues();
    await prisma.$disconnect();
    vi.restoreAllMocks();
  });

  it('works with a key made in the app until the artist revokes it', async () => {
    const made = await inApp('POST', '', { name: 'Claude', accountIds: ['artist'] });
    expect(made.status).toBe(201);
    const { id, key } = await made.json();

    const client = await connect(key);
    const { tools } = await client.listTools();
    const guide = await readFile(new URL('../../../../docs/mcp.md', import.meta.url), 'utf8');
    const described = [...guide.matchAll(/^\| `([a-z_]+)` /gm)].map((match) => match[1]);
    expect(described).toEqual(tools.map((tool) => tool.name));

    const result: any = await client.callTool({ name: 'list_accounts', arguments: {} });
    expect(JSON.parse(result.content[0].text)).toMatchObject({
      accounts: [{ id: 'artist', username: 'mira' }],
      server_timezone: 'Asia/Jakarta',
    });

    expect((await inApp('DELETE', `/${id}`)).status).toBe(204);
    await expect(client.callTool({ name: 'list_accounts', arguments: {} })).rejects.toThrow();
  });

  it('answers only to names it knows, and to no website or browser session', async () => {
    // Without a key: 401 for an accepted name, 403 for any other
    expect(await statusFor({ host: 'art.home.example' })).toBe(401);
    expect(await statusFor({ host: 'localhost:4000' })).toBe(401);
    expect(await statusFor({ host: 'unknown.example' })).toBe(403);
    expect(await statusFor({ host: 'localhost', origin: 'https://elsewhere.example' })).toBe(403);
    expect(await statusFor({ host: 'localhost', cookie })).toBe(401);
  });
});
