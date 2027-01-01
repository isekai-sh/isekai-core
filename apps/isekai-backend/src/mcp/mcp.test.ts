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
import type { Server } from 'node:http';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import express from 'express';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod4';

// Accounts, filters, pages and sign-in are tested on a real database in mcp.postgres.test.ts
const mocks = vi.hoisted(() => {
  process.env.TZ = 'Asia/Jakarta';
  const table = () => ({
    findMany: vi.fn(async (): Promise<any[]> => []),
    groupBy: vi.fn(async (): Promise<any[]> => []),
    count: vi.fn(async () => 0),
    findFirst: vi.fn(async (): Promise<any> => null),
    findUniqueOrThrow: vi.fn(async (): Promise<any> => ({ id: 'u1' })),
  });
  return {
    prisma: {
      user: table(),
      deviation: table(),
      saleQueue: table(),
      subscriptionQueue: table(),
      automation: table(),
      pricePreset: table(),
      template: table(),
      generationRecipe: table(),
      agentActivity: { create: vi.fn(async () => ({ id: 'a1' })), update: vi.fn(async () => ({})) },
    },
    statuses: new Map<string, object>(),
    storage: { head: vi.fn(), download: vi.fn() },
    token: vi.fn(async () => 'token'),
    limiter: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
  };
});
vi.mock('../db/index.js', () => ({ prisma: mocks.prisma }));
vi.mock('../lib/env.js', () => ({ env: { DRAFT_TRASH_RETENTION_DAYS: 7 } }));
vi.mock('../queues/deviation-publisher.js', () => ({}));
vi.mock('../lib/forecast.js', async (original) => ({
  ...(await original<typeof import('../lib/forecast.js')>()),
  automationStatuses: async () => mocks.statuses,
}));
vi.mock('../queues/thumbnails.js', () => ({}));
vi.mock('../lib/logger.js', () => ({ logger: { error: vi.fn() } }));
vi.mock('../lib/deviantart.js', () => ({ refreshTokenIfNeeded: mocks.token }));
vi.mock('../lib/upload-service.js', () => ({
  getStorageService: () => mocks.storage,
  MAX_FILE_SIZE: 1000,
  ALLOWED_MIME_TYPES: ['image/png'],
}));
vi.mock('../middleware/rate-limit.js', () => ({ agentBadKeyLimiter: mocks.limiter }));
vi.mock('../lib/agent-access.js', async (original) => ({
  ...(await original<typeof import('../lib/agent-access.js')>()),
  authenticateAgent: async (key: string) =>
    key === 'good'
      ? {
          keyId: 'k1',
          name: 'Agent',
          creatorId: 'u1',
          permissions: [],
          accountIds: ['u1'],
          callsPerMinute: 1000,
          postsPerDay: 50,
          publishNeedsApproval: true,
        }
      : null,
}));

import { createMcpEndpoint, mcpHosts } from './endpoint.js';
import { loadPage, readCursor, writeCursor } from './paging.js';
import { clip, problemText } from './text.js';
import { formatTime, nextRunOf, timeInput } from './time.js';

const at = new Date('2027-01-01T11:00:00Z');
const user = { username: 'artist' };
const file = {
  id: 'f1',
  sortOrder: 0,
  createdAt: at,
  originalFilename: 'a.png',
  mimeType: 'image/png',
  fileSize: 9,
  storageKey: 'key',
  publishState: 'pending',
  variants: [] as object[],
};
const post = {
  id: 'p1',
  userId: 'u1',
  user,
  title: 'Title',
  status: 'scheduled',
  tags: ['cat'],
  galleryIds: [],
  createdAt: at,
  scheduledAt: at,
  actualPublishAt: new Date('2027-01-01T11:03:00Z'),
  files: [file],
  subscriptionQueues: [] as object[],
};

describe('MCP endpoint', () => {
  let server: Server;
  let url: string;
  let client: Client;

  async function call(name: string, args: object = {}) {
    const result: any = await client.callTool({ name, arguments: args as any });
    const [{ text }, image] = result.content;
    return result.isError ? { refused: text } : { ...JSON.parse(text), image };
  }

  beforeAll(async () => {
    const app = express();
    app.use('/mcp', createMcpEndpoint({ hosts: ['127.0.0.1'] }));
    await new Promise<void>((resolve) => (server = app.listen(0, '127.0.0.1', resolve)));
    url = `http://127.0.0.1:${(server.address() as any).port}/mcp`;
    client = new Client(
      { name: 'test', version: '1' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } }
    );
    const requestInit = { headers: { Authorization: 'Bearer good' } };
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit }));
  });
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    await client.close();
    server.closeAllConnections();
    server.close();
  });

  it('refuses a wrong key and a foreign Origin', async () => {
    const send = (headers: Record<string, string>) => fetch(url, { method: 'POST', headers });
    expect((await send({})).status).toBe(401);
    expect(mocks.limiter).toHaveBeenCalled();
    const foreign = { authorization: 'Bearer good', origin: 'https://evil.example' };
    expect((await send(foreign)).status).toBe(403);
  });

  it('lists accounts and an overview', async () => {
    const account = {
      id: 'u1',
      username: 'artist',
      deviantArtAuthState: 'active',
      refreshTokenExpiresAt: new Date(Date.now() + 1000),
    };
    mocks.prisma.user.findMany.mockResolvedValue([account]);
    mocks.prisma.deviation.groupBy.mockResolvedValue([
      { userId: 'u1', status: 'draft', _count: { _all: 3 } },
    ]);
    expect((await call('list_accounts')).accounts).toEqual([
      { id: 'u1', username: 'artist', connected: true, posts: { draft: 3 } },
    ]);

    mocks.prisma.user.findMany.mockResolvedValue([
      { ...account, refreshTokenExpiresAt: new Date(0) },
    ]);
    mocks.prisma.generationRecipe.findMany.mockResolvedValue([{ name: 'G', pausedAt: at, user }]);
    mocks.prisma.saleQueue.groupBy.mockResolvedValue([{ status: 'failed', _count: { _all: 2 } }]);
    mocks.prisma.automation.findMany.mockResolvedValue(
      [2, 1].map((hour) => ({
        id: `a${hour}`,
        name: 'Daily',
        enabled: true,
        user,
        scheduleRules: [{ enabled: true, nextRunAt: new Date(at.getTime() + hour * 3_600_000) }],
      }))
    );
    expect(await call('get_overview')).toMatchObject({
      needs_attention: {
        accounts_to_reconnect: { accounts: ['artist'] },
        paused_generators: { count: 1 },
        failed_sales: 2,
      },
      next_automation_runs: {
        runs: [
          { automation_id: 'a1', at: '2027-01-01T19:00:00+07:00' },
          { automation_id: 'a2', at: '2027-01-01T20:00:00+07:00' },
        ],
      },
    });
  });

  it('finds and shows posts', async () => {
    mocks.prisma.deviation.findMany.mockResolvedValue([post]);
    mocks.prisma.deviation.count.mockResolvedValue(1);
    const args = { text: 'a', tag: 'cat', folder_id: 'F', curation: 'curated', date: 'scheduled' };
    expect(await call('search_posts', args)).toMatchObject({
      posts: [{ id: 'p1', publishes_at: '2027-01-01T18:03:00+07:00' }],
      total: 1,
    });

    expect((await call('get_post', { post_id: 'p2' })).refused).toContain('not found');
    mocks.prisma.deviation.findFirst.mockResolvedValue({
      ...post,
      isMature: true,
      generationQa: { approved: false, score: 2, reasons: [{ text: 'Six fingers' }] },
      saleQueue: { status: 'pending', price: 100 },
      subscriptionQueues: [{ status: 'pending', targetTierName: 'Gold', dryRun: true }],
    });
    expect(await call('get_post', { post_id: 'p1' })).toMatchObject({
      mature: true,
      picture_check: { reasons: ['Six fingers'] },
      sale: { price_cents: 100 },
      subscription_submissions: [{ tier: 'Gold' }],
      files: [{ number: 1, name: 'a.png' }],
    });
  });

  it('shows an image, two at a time', async () => {
    const png = await sharp({
      create: { width: 300, height: 200, channels: 3, background: 'red' },
    })
      .png()
      .toBuffer();
    let loading = 0;
    let most = 0;
    mocks.prisma.deviation.findFirst.mockResolvedValue(post);
    mocks.storage.head.mockResolvedValue({ contentLength: 10 });
    mocks.storage.download.mockImplementation(async () => {
      most = Math.max(most, ++loading);
      await new Promise((resolve) => setTimeout(resolve, 20));
      loading--;
      return png;
    });
    const args = { post_id: 'p1', max_size: 150 };
    const shown = await Promise.all([1, 2, 3, 4, 5].map(() => call('view_image', args)));
    expect(shown.map((answer) => answer.shown)).toEqual(Array(5).fill('150x100'));
    expect(shown[0].image).toMatchObject({ type: 'image', mimeType: 'image/jpeg' });
    expect(most).toBe(2);

    mocks.storage.head.mockResolvedValue({ contentLength: 1001 });
    expect((await call('view_image', args)).refused).toContain('too large');
    mocks.storage.head.mockRejectedValue(new Error('http://storage.internal'));
    expect((await call('view_image', args)).refused).toMatch(/^Something went wrong/);
  });

  it('lists folders, automations, queues and presets', async () => {
    const realFetch = globalThis.fetch;
    const deviantArt = vi.fn(async () =>
      Response.json({ results: [{ folderid: 'F', name: 'Best' }], has_more: true, next_offset: 1 })
    );
    vi.stubGlobal('fetch', (input: any, init: any) =>
      String(input).includes('deviantart.com') ? deviantArt() : realFetch(input, init)
    );
    const { folders, next_cursor: cursor } = await call('list_folders');
    expect(folders).toEqual([{ id: 'F', name: 'Best' }]);
    expect((await call('list_folders', { cursor })).folders).toHaveLength(1);
    deviantArt.mockResolvedValue(new Response('', { status: 429 }));
    expect((await call('list_folders')).refused).toContain('limiting');

    const automation = {
      userId: 'u1',
      user,
      enabled: true,
      draftSelectionMethod: 'fifo',
      jitterMaxSeconds: 0,
      scheduleRules: [],
      defaultValues: [],
      executionLogs: [],
    };
    const rule = { id: 'r1', type: 'fixed_time', timeOfDay: '11:00', enabled: true, createdAt: at };
    mocks.prisma.automation.findMany.mockResolvedValue([
      {
        ...automation,
        id: 'a1',
        name: 'Weekly',
        kind: 'subscription',
        subscriptionTargetTierNames: ['Gold'],
        scheduleRules: [{ ...rule, priority: 0, daysOfWeek: ['friday'], deviationsPerInterval: 2 }],
        executionLogs: [
          {
            plannedFor: at,
            requestedCount: 2,
            scheduledCount: 1,
            outcome: 'partly',
            reasonCode: 'no_images',
          },
        ],
      },
      { ...automation, id: 'a2', name: 'Paused' },
      { ...automation, id: 'a3', name: 'Off', enabled: false },
    ]);
    const silent = { reason: 'helper_silent', text: 'Helper not seen', fix: 'helper' };
    mocks.statuses.set('a1', { nextAt: at.toISOString(), block: silent, warning: null });
    mocks.statuses.set('a2', {
      nextAt: null,
      block: { ...silent, reason: 'paused' },
      warning: null,
    });
    const { automations } = await call('list_automations');
    expect(automations[0]).toMatchObject({
      does: '2 posts for subscribers of Gold every Friday at 11:00. Oldest first.',
      for: { subscribers_of: ['Gold'] },
      schedule: [{ posts: 2, times: ['11:00'], days: ['friday'] }],
      status: 'cannot_post',
      reason: 'Helper not seen',
      next_run: '2027-01-01T18:00:00+07:00',
      last_run: { posts: 1, wanted: 2, problem: 'Only 1 of 2 images were left.' },
    });
    expect(automations.map((row: any) => row.status)).toEqual(['cannot_post', 'paused', 'off']);

    const item = {
      id: 'q1',
      userId: 'u1',
      user,
      status: 'pending',
      deviation: post,
      createdAt: at,
    };
    mocks.prisma.saleQueue.findMany.mockResolvedValue([
      { ...item, price: 1550, pricePreset: { name: 'Low', currency: 'USD' } },
    ]);
    mocks.prisma.subscriptionQueue.findMany.mockResolvedValue([
      { ...item, targetTierNames: ['Gold'] },
    ]);
    expect((await call('list_queue', { queue: 'sale' })).items[0].price).toBe('15.50 USD');
    expect((await call('list_queue', { queue: 'subscription' })).items[0].tiers).toEqual(['Gold']);

    mocks.prisma.pricePreset.findMany.mockResolvedValue([
      { id: 'x', user, name: 'Low', price: 1550, minPrice: null, maxPrice: null, currency: 'USD' },
    ]);
    mocks.prisma.template.findMany.mockResolvedValue([
      { id: 't', user, name: 'Cats', content: { tags: ['cat'] } },
    ]);
    expect((await call('list_presets', { kind: 'price' })).presets[0].price).toBe('15.50 USD');
    expect((await call('list_presets', { kind: 'tag' })).presets[0].tags).toEqual(['cat']);
    const one = { kind: 'tag', preset_id: 'gone' };
    expect((await call('list_presets', one)).refused).toContain('not found');
  });
});

describe('allowed hosts', () => {
  it('are this machine, the addresses of the app and the extra ones', () => {
    const env = {
      FRONTEND_URL: 'https://app.example.com',
      DEVIANTART_REDIRECT_URI: 'https://api.example.com:4000/api/auth/deviantart/callback',
      MCP_ALLOWED_HOSTS: ['isekai.example.com', 'localhost'],
    };
    expect(mcpHosts(env)).toEqual([
      'localhost',
      '127.0.0.1',
      '[::1]',
      'app.example.com',
      'api.example.com',
      'isekai.example.com',
    ]);
  });
});

describe('times', () => {
  it('have the offset of the server', () => {
    expect(formatTime(new Date('2026-12-31T20:00:00Z'))).toBe('2027-01-01T03:00:00+07:00');
    expect(formatTime(null)).toBeUndefined();
  });

  it('need an offset', () => {
    expect(timeInput.parse('2027-01-31T18:00:00+07:00')).toEqual(new Date('2027-01-31T11:00:00Z'));
    for (const text of ['2027-01-31T18:00:00', '2027-01-31', '2027-02-30T18:00:00Z', 'now']) {
      expect(() => timeInput.parse(text)).toThrow('UTC offset');
    }
  });

  it('give the earliest rule that is on', () => {
    const rule = (hour: number, enabled = true) => ({
      enabled,
      nextRunAt: new Date(Date.UTC(2027, 0, 1, hour)),
    });
    const scheduleRules = [rule(5), rule(3), rule(1, false), { enabled: true, nextRunAt: null }];
    expect(nextRunOf({ enabled: true, scheduleRules })).toEqual(rule(3).nextRunAt);
    expect(nextRunOf({ enabled: false, scheduleRules })).toBeNull();
    expect(nextRunOf({ enabled: true, scheduleRules: [] })).toBeNull();
  });
});

describe('texts', () => {
  it('are cut between characters', () => {
    expect(clip('abcdef', 4)).toBe('abc…');
    expect(clip('ab😀def', 4)).toBe('ab…');
    expect(clip('', 4)).toBeUndefined();
  });

  it('lose addresses and storage keys', () => {
    expect(problemText('getaddrinfo ENOTFOUND minio')).toBe('getaddrinfo ENOTFOUND [address]');
    expect(problemText('GET http://minio:9000/b/x.png failed')).toBe('GET [address] failed');
    expect(problemText('No deviations/u1/a---1.png here')).toBe('No [file] here');
    expect(problemText('See https://www.deviantart.com/help.')).toContain('deviantart.com/help');
    expect(problemText('See https://deviantart.com.evil.example/')).toBe('See [address]');
  });

  it('do not take long to clean', () => {
    const start = Date.now();
    problemText('x'.repeat(200_000));
    expect(Date.now() - start).toBeLessThan(200);
  });
});

describe('cursors', () => {
  it('only continue their own list', () => {
    const cursor = writeCursor({ limit: 5 }, 7);
    expect(readCursor({ limit: 9, cursor }, z.int())).toBe(7);
    expect(() => readCursor({ cursor, tag: 'x' } as object, z.int())).toThrow('cursor');
    expect(() => readCursor({ cursor }, z.string())).toThrow('cursor');
  });

  it('start after the last row', async () => {
    const query = vi.fn(async () => [1, 2, 3].map((n) => ({ id: `${n}`, createdAt: at })));
    const order = { field: 'createdAt', kind: 'date', direction: 'desc' } as const;
    const { rows, next_cursor: cursor } = await loadPage({ limit: 2 }, order, query);
    expect(rows).toHaveLength(2);
    await loadPage({ limit: 2, cursor }, order, query);
    expect(query).toHaveBeenLastCalledWith({
      where: { OR: [{ createdAt: { lt: at } }, { createdAt: at, id: { lt: '2' } }] },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 3,
    });
  });
});
