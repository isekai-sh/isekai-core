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

import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// The other limiters in the same module keep their counts in Redis and load scripts on import.
vi.mock('../lib/redis-client.js', () => ({
  RedisClientManager: { getClient: async () => ({ call: async () => 'sha' }) },
}));

vi.mock('../db/index.js', () => ({
  prisma: {
    apiKey: {
      // Every well-formed key belongs to some artist.
      findFirst: vi.fn(async ({ where }: { where: { keyHash: string } }) => ({
        id: where.keyHash,
        userId: 'user',
        user: { id: 'user' },
      })),
      update: vi.fn(async () => ({})),
    },
  },
}));

import { apiKeyAuthMiddleware } from './api-key-auth.js';
import { comfyUIUploadLimiter } from './rate-limit.js';
import { generateApiKey } from '../lib/api-key-utils.js';

let url: string;
let close: () => void;

beforeAll(() => {
  process.env.COMFYUI_UPLOAD_RATE_LIMIT = '150';
  const app = express();
  app.post('/upload', apiKeyAuthMiddleware, comfyUIUploadLimiter, (_req, res) =>
    res.sendStatus(201)
  );
  const server = app.listen(0);
  close = () => server.close();
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/upload`;
});

afterAll(() => {
  delete process.env.COMFYUI_UPLOAD_RATE_LIMIT;
  close();
});

const upload = (key: string) =>
  fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${key}` } });

async function statuses(key: string, count: number) {
  const seen: number[] = [];
  for (let i = 0; i < count; i++) seen.push((await upload(key)).status);
  return seen;
}

describe('ComfyUI upload limits', () => {
  it('counts each API key on its own, up to the configured limit', async () => {
    const first = generateApiKey().key;
    const second = generateApiKey().key;

    expect(new Set(await statuses(first, 150))).toEqual(new Set([201]));
    const refused = await upload(first);

    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    await expect(refused.json()).resolves.toMatchObject({
      error: 'Too Many Requests',
      message: expect.stringContaining('API key'),
    });
    expect((await upload(second)).status).toBe(201);
  });

  it('limits requests with a bad key by IP without blocking good keys there', async () => {
    expect(new Set(await statuses('wrong', 100))).toEqual(new Set([401]));
    const refused = await upload('wrong');

    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).not.toBeNull();
    await expect(refused.json()).resolves.toMatchObject({ error: 'Too Many Requests' });
    expect((await upload(generateApiKey().key)).status).toBe(201);
  });
});
