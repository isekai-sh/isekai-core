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
    needsYou: vi.fn(),
    getPause: vi.fn(async (): Promise<any> => null),
    nextComingItems: vi.fn(async (): Promise<any> => ({ items: [], lasts: null })),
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
vi.mock('../lib/needs-you.js', () => ({ needsYou: mocks.needsYou }));
vi.mock('../lib/pause.js', () => ({ getPause: mocks.getPause }));
vi.mock('../lib/forecast.js', () => ({ nextComingItems: mocks.nextComingItems }));
vi.mock('../lib/helper-state.js', () => ({
  getHelperState: async () => ({ state: 'silent', lastSeenAt: '2026-12-25T04:00:00Z' }),
}));
vi.mock('../lib/upload-service.js', () => ({
  getStorageService: () => mocks.storage,
  getPublicUrl: (key: string) => key,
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
const user = { username: 'artist', postingPausedAt: null, automations: [{ name: 'Daily' }] };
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
  stashItemId: null,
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
        scheduleRules: [
          {
            enabled: true,
            nextRunAt: new Date(at.getTime() + hour * 3_600_000),
            nextRunTimezone: 'Asia/Jakarta',
          },
        ],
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

  it('tells of each account what its owner sees on Home', async () => {
    mocks.prisma.user.findMany.mockResolvedValue([{ id: 'u1', username: 'artist' }]);
    mocks.getPause.mockResolvedValueOnce({
      since: '2027-01-01T00:00:00Z',
      until: null,
      waiting: 3,
      firstAt: '2027-01-01T11:05:00Z',
      lastAt: '2027-01-01T12:05:00Z',
    });
    const row = { id: 'p1', title: 'Title' };
    const automation = { id: 'a1', name: 'Friday' };
    mocks.nextComingItems.mockResolvedValueOnce({
      items: [
        { type: 'post', at: '2027-01-02T03:00:00Z', post: row },
        {
          type: 'run',
          at: '2027-01-08T04:00:00Z',
          lateByUpTo: 0,
          automation,
          audience: { tiers: ['Tall'] },
          wanted: 5,
          available: 0,
          takes: 'oldest',
          likely: [],
          blocked: { reason: 'no_images', text: 'No Ready images are left.', fix: 'add_images' },
        },
      ],
      lasts: { left: 9, perDay: 3, until: null },
    });
    mocks.needsYou.mockResolvedValueOnce({
      items: [
        { type: 'reconnect' },
        { type: 'may_be_live', post: row },
        { type: 'request', request: { id: 'r1', posts: [row], expiresAt: '2027-01-02T00:00:00Z' } },
        { type: 'failed', group: 'g', text: 'No answer', fix: 'retry', ids: ['p1'], sample: [row] },
        { type: 'automation', ...automation, block: { text: 'No Ready images are left.' } },
        { type: 'sales_failed', count: 2 },
        { type: 'generator_paused', id: 'g1', name: 'G', reason: 'Too many failed' },
        { type: 'comfy_silent', id: 'g1', name: 'G', since: '2027-01-01T00:00:00Z' },
        { type: 'review', count: 4 },
      ],
      isComplete: false,
    });
    const { accounts } = await call('get_overview');
    expect(accounts).toEqual([
      {
        account_id: 'u1',
        account: 'artist',
        needs_you: {
          count: 9,
          causes: [
            { type: 'reconnect' },
            { type: 'may_be_live', post_id: 'p1' },
            {
              type: 'request',
              request_id: 'r1',
              post_ids: ['p1'],
              expires_at: '2027-01-02T07:00:00+07:00',
            },
            { type: 'failed', problem: 'No answer', fix: 'retry', count: 1, post_ids: ['p1'] },
            {
              type: 'automation',
              automation_id: 'a1',
              name: 'Friday',
              problem: 'No Ready images are left.',
            },
            { type: 'sales_failed', count: 2 },
            { type: 'generator_paused', generator_id: 'g1', name: 'G', problem: 'Too many failed' },
            {
              type: 'comfy_silent',
              generator_id: 'g1',
              name: 'G',
              since: '2027-01-01T07:00:00+07:00',
            },
            { type: 'review', count: 4 },
          ],
        },
        posting: {
          paused: true,
          since: '2027-01-01T07:00:00+07:00',
          until: 'a person resumes it',
          posts_waiting: 3,
          first_post_after_it: '2027-01-01T18:05:00+07:00',
          last_post_after_it: '2027-01-01T19:05:00+07:00',
        },
        browser_helper: { state: 'silent', last_seen: '2026-12-25T11:00:00+07:00' },
        coming_up: [
          { at: '2027-01-02T10:00:00+07:00', post_id: 'p1', title: 'Title' },
          {
            at: '2027-01-08T11:00:00+07:00',
            automation_id: 'a1',
            automation: 'Friday',
            subscriber_tiers: ['Tall'],
            posts_wanted: 5,
            posts_it_will_find: 0,
            will_not_post_because: 'No Ready images are left.',
          },
        ],
        ready_images_last: { left: 9, used_per_day: 3, until: 'more than 60 days' },
        could_not_load: ['a part of needs_you'],
      },
    ]);
  });

  it('names what it could not load', async () => {
    mocks.prisma.user.findMany.mockResolvedValue([{ id: 'u1', username: 'artist' }]);
    mocks.needsYou.mockRejectedValueOnce(new Error('No answer'));
    const { accounts } = await call('get_overview');
    expect(accounts).toEqual([
      {
        account_id: 'u1',
        account: 'artist',
        posting: { paused: false },
        browser_helper: expect.any(Object),
        coming_up: [],
        could_not_load: ['needs_you'],
      },
    ]);
  });

  it('finds and shows posts', async () => {
    mocks.prisma.deviation.findMany.mockResolvedValue([post]);
    mocks.prisma.deviation.count.mockResolvedValue(1);
    const args = { text: 'a', tag: 'cat', folder_id: 'F', looked_at: true, date: 'scheduled' };
    expect(await call('search_posts', args)).toMatchObject({
      posts: [
        {
          id: 'p1',
          publishes_at: '2027-01-01T18:03:00+07:00',
          state: 'scheduled',
          sentence: expect.stringContaining('18:0'),
          planned_by: 'a person',
        },
      ],
      total: 1,
    });
    mocks.prisma.deviation.findMany.mockResolvedValue([
      { ...post, user: { ...user, postingPausedAt: at }, automation: { id: 'a', name: 'Daily' } },
      { ...post, status: 'draft', scheduledAt: null, actualPublishAt: null },
    ]);
    expect((await call('search_posts')).posts).toMatchObject([
      { sentence: expect.stringContaining('resumes'), planned_by: 'automation "Daily"' },
      { state: 'ready', sentence: expect.stringContaining('Daily') },
    ]);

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

    // All that is left of a published post
    mocks.prisma.deviation.findFirst.mockResolvedValue({
      ...post,
      files: [],
      thumbnailKey: 'kept',
    });
    mocks.storage.download.mockClear();
    expect((await call('view_image', { post_id: 'p1' })).note).toContain('kept after publishing');
    expect(mocks.storage.download).toHaveBeenCalledWith('kept');
    expect((await call('view_image', { post_id: 'p1', file_number: 2 })).refused).toBeDefined();
    mocks.prisma.deviation.findFirst.mockResolvedValue(post);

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
      { ...item, price: 1550, currency: 'USD', pricePreset: { name: 'Low' } },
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
      nextRunTimezone: 'Asia/Jakarta',
    });
    const scheduleRules = [
      rule(5),
      rule(3),
      rule(1, false),
      { ...rule(1), nextRunAt: null },
      { ...rule(2), nextRunTimezone: 'UTC' }, // Planned again once the publisher has seen it
    ];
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
