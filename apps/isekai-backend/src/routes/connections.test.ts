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
import type { AddressInfo } from 'node:net';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const findPostRows = vi.hoisted(() => vi.fn());
vi.mock('../lib/post-row.js', () => ({ findPostRows }));
vi.mock('../lib/helper-state.js', () => ({
  getHelperState: vi.fn(async () => ({ state: 'never', lastSeenAt: null })),
}));

import { connectionsRouter } from './connections.js';

async function get(headers: Record<string, string> = {}) {
  const app = express();
  app.set('trust proxy', 1);
  app.use((req, _res, next) => {
    req.user = { id: 'account-1' } as never;
    next();
  });
  app.use(connectionsRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/`, { headers });
    return { port, body: (await response.json()) as Record<string, unknown> };
  } finally {
    server.close();
  }
}

describe('GET /connections', () => {
  beforeEach(() => findPostRows.mockReset().mockResolvedValue([]));

  it('names the address it was reached at, also behind a proxy', async () => {
    const direct = await get();
    expect(direct.body).toEqual({
      uploadAddress: `http://127.0.0.1:${direct.port}`,
      helper: { state: 'never', lastSeenAt: null },
      lastImage: null,
    });

    const proxied = await get({
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'art.example.test',
    });
    expect(proxied.body.uploadAddress).toBe('https://art.example.test');
  });

  it('shows the newest image of this account that came with an upload key', async () => {
    const post = { id: 'post-1', title: 'First', addedAt: '2027-01-01T11:00:00.000Z' };
    findPostRows.mockResolvedValue([post]);

    const { body } = await get();

    expect(body.lastImage).toEqual({ at: post.addedAt, post });
    const [userId, query] = findPostRows.mock.calls[0];
    expect(userId).toBe('account-1');
    expect(query).toMatchObject({
      where: { ingestSource: { in: ['manual_review', 'direct_to_draft'] } },
      take: 1,
    });
  });
});
