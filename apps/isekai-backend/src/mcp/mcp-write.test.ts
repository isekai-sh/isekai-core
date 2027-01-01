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
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Keys, limits, constraints and calls at the same time are tested on a real database in
// mcp-write.postgres.test.ts
const world = vi.hoisted(() => {
  process.env.TZ = 'Asia/Jakarta';
  return { prisma: undefined as any, stored: new Map<string, number>() };
});
const queue = vi.hoisted(() => ({
  publishDeviationNow: vi.fn(),
  scheduleDeviation: vi.fn(),
  cancelScheduledDeviation: vi.fn(),
}));
vi.mock('../db/index.js', async (original) => {
  const { createMemoryPrisma } = await import('../test-helpers/memory-prisma.js');
  world.prisma = createMemoryPrisma();
  return { ...(await original<object>()), prisma: world.prisma };
});
vi.mock('../queues/deviation-publisher.js', () => queue);
vi.mock('../lib/forecast.js', async (original) => ({
  ...(await original<typeof import('../lib/forecast.js')>()),
  automationStatuses: async () => {
    const rules = await world.prisma.automationScheduleRule.findMany();
    const nextAt = rules.map((rule: any) => rule.nextRunAt.toISOString()).sort()[0];
    return new Map([['a', { nextAt, block: null, warning: null }]]);
  },
}));
vi.mock('../queues/thumbnails.js', () => ({ queueThumbnailGenerationNonFatal: vi.fn() }));
vi.mock('../lib/env.js', () => ({ env: { DRAFT_TRASH_RETENTION_DAYS: 7 } }));
vi.mock('../lib/logger.js', () => ({ logger: { error: vi.fn() } }));
vi.mock('../lib/upload-service.js', () => ({
  ALLOWED_MIME_TYPES: ['image/png'],
  MAX_FILE_SIZE: 1000,
  generateStorageKey: (_userId: string, name: string) => `${name}-${Math.random()}`,
  getPresignedUploadUrl: async (key: string) => `https://storage.example/${key}`,
  getPublicUrl: (key: string) => `https://pictures.example/${key}`,
  getStoredObject: async (key: string) =>
    world.stored.has(key)
      ? { contentLength: world.stored.get(key), contentType: 'image/png' }
      : null,
  copyStoredObject: async (from: string, to: string) =>
    void world.stored.set(to, world.stored.get(from)!),
  getStorageService: vi.fn(),
}));
vi.mock('../middleware/rate-limit.js', () => ({
  agentBadKeyLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import { generateAgentKey } from '../lib/agent-access.js';
import { errorHandler } from '../middleware/error.js';
import { agentRequestsRouter } from '../routes/agent-requests.js';
import { createMcpEndpoint } from './endpoint.js';
import { spreadTimes } from './tools/schedule.js';

const HOUR_MS = 60 * 60 * 1000;
const at = (hours: number) =>
  new Date(Math.ceil(Date.now() / 60_000) * 60_000 + hours * HOUR_MS).toISOString();

describe('MCP write tools', () => {
  let server: Server;
  let url: string;
  let client: Client;

  async function call(name: string, args: object) {
    const result: any = await client.callTool({ name, arguments: args as any });
    const { text } = result.content[0];
    return result.isError ? { error: text } : JSON.parse(text);
  }
  async function person(method: string, path = '', userId = 'artist') {
    const response = await fetch(`${url}/agent-requests${path}`, {
      method,
      headers: { 'x-user': userId },
    });
    return { status: response.status, body: await response.json() };
  }

  async function makePost(fields: Record<string, any> = {}) {
    const { file = {}, ...data } = fields;
    const post = await world.prisma.deviation.create({
      data: { userId: 'artist', title: 'A', ...data },
    });
    await world.prisma.deviationFile.create({
      data: { deviationId: post.id, storageKey: 'k', mimeType: 'image/png', fileSize: 4, ...file },
    });
    return post.id as string;
  }
  const getPost = (id: string) => world.prisma.deviation.findUnique({ where: { id } });
  const scheduledAt = (hours: number) => ({
    status: 'scheduled',
    scheduledAt: new Date(at(hours)),
    actualPublishAt: new Date(at(hours)),
  });

  beforeAll(async () => {
    const app = express();
    app.use('/mcp', createMcpEndpoint({ hosts: ['127.0.0.1'] }));
    app.use(
      '/agent-requests',
      (req, _res, next) => {
        req.user = { id: req.headers['x-user'] } as any;
        next();
      },
      agentRequestsRouter
    );
    app.use(errorHandler);
    await new Promise<void>((resolve) => (server = app.listen(0, '127.0.0.1', resolve)));
    url = `http://127.0.0.1:${(server.address() as any).port}`;
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    for (const method of ['warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation(() => {});
    }
    world.prisma.clear();
    world.stored.clear();
    for (const id of ['artist', 'other']) {
      await world.prisma.user.create({ data: { id, deviantartId: id, username: id } });
    }
    const { key, hash } = generateAgentKey();
    await world.prisma.agentKey.create({
      data: {
        id: 'k1',
        userId: 'artist',
        name: 'Helper',
        keyHash: hash,
        permissions: ['edit', 'schedule', 'publish', 'automations'],
        callsPerMinute: 1000,
        postsPerDay: 5,
        postsUsed: 0,
        publishNeedsApproval: true,
        expiresAt: new Date(Date.now() + 24 * HOUR_MS),
      },
    });
    await world.prisma.agentKeyAccount.create({ data: { keyId: 'k1', userId: 'artist' } });
    await client?.close();
    client = new Client(
      { name: 'test', version: '1' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } }
    );
    const requestInit = { headers: { Authorization: `Bearer ${key}` } };
    await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit }));
  });

  afterAll(async () => {
    await client.close();
    server.closeAllConnections();
    server.close();
  });

  it('spreads times evenly on whole minutes', () => {
    const from = new Date('2030-01-01T10:00:00Z');
    const to = new Date('2030-01-01T11:00:00Z');
    const times = spreadTimes(4, from, to).map((time) => time.toISOString().slice(11, 16));
    expect(times).toEqual(['10:00', '10:20', '10:40', '11:00']);
    expect(spreadTimes(1, from, to)).toEqual([from]);
    expect(spreadTimes(8, from, to).every((time) => time.getTime() % 60_000 === 0)).toBe(true);
  });

  it('makes a draft from uploaded files', async () => {
    const args = {
      request_id: 'up',
      account_id: 'artist',
      title: 'New',
      files: [{ name: 'a.png', type: 'image/png', bytes: 4 }],
    };
    const { files } = await call('start_upload', args);
    const finish = () => call('finish_upload', { request_id: 'up' });
    expect((await finish()).error).toContain('did not reach storage');
    world.stored.set(files[0].url.split('/').pop(), 4);
    const { post_id } = await finish();
    expect(await getPost(post_id)).toMatchObject({ title: 'New', curationStatus: 'uncurated' });
    const [file] = await world.prisma.deviationFile.findMany();
    expect(files[0].url).not.toContain(file.storageKey);
    expect(await finish()).toMatchObject({ post_id, was_finished_before: true });
    expect(await call('start_upload', args)).toMatchObject({ state: 'done', post_id });
    expect((await call('start_upload', { ...args, title: 'B' })).error).toContain('something else');
  });

  it('edits, reviews and organizes posts', async () => {
    const draft = await makePost();
    const image = await makePost({ status: 'review' });
    const soon = await makePost(scheduledAt(0.5));
    const edited = await call('update_posts', {
      posts: [draft, soon, 'gone'].map((post_id) => ({ post_id, title: 'B', mature: 'strict' })),
    });
    expect(edited).toMatchObject({ done: 1, refused: 2 });
    expect(await getPost(draft)).toMatchObject({ title: 'B', matureLevel: 'strict' });
    expect((await getPost(soon)).title).toBe('A');
    const nothing = await call('update_posts', { posts: [{ post_id: draft }] });
    expect(nothing.results[0].refused).toContain('what to change');

    const act = async (name: string, id: string, args: object) =>
      (await call(name, { post_ids: [id], ...args })).results[0];
    await act('review_posts', image, { decision: 'reject' });
    expect(await getPost(image)).toMatchObject({ status: 'trashed', trashedFrom: 'review' });
    await act('organize_drafts', image, { action: 'restore' });
    expect((await getPost(image)).status).toBe('review');
    await act('review_posts', image, { decision: 'approve' });
    expect((await getPost(image)).status).toBe('draft');
    expect(await act('organize_drafts', draft, { action: 'keep' })).toMatchObject({ kept: true });
    await act('organize_drafts', draft, { action: 'trash' });
    expect(await getPost(draft)).toMatchObject({ status: 'trashed', trashedFrom: 'draft' });
    for (const action of ['keep', 'trash']) {
      expect((await act('organize_drafts', draft, { action })).refused).toContain('a draft');
    }
    expect((await act('organize_drafts', image, { action: 'restore' })).refused).toContain('trash');
  });

  it('schedules an hour ahead at least, and gives the limit back after a failure', async () => {
    const post = await makePost();
    const schedule = async (time: string) =>
      (await call('schedule_posts', { posts: [{ post_id: post, at: time }] })).results[0];
    const used = async () =>
      (await world.prisma.agentKey.findUnique({ where: { id: 'k1' } })).postsUsed;

    expect((await schedule(at(0.5))).refused).toContain('at least 1 hour');
    queue.scheduleDeviation.mockRejectedValueOnce(new Error('Queue is down'));
    expect((await schedule(at(2))).refused).toContain('could not be scheduled');
    expect(await used()).toBe(0);
    await schedule(at(2));
    expect(await getPost(post)).toMatchObject({
      status: 'scheduled',
      scheduledByAgentKeyId: 'k1',
    });
    await schedule(at(2));
    await schedule(at(3));
    expect(await used()).toBe(2);
    await call('unschedule_posts', { post_ids: [post] });
    expect(await getPost(post)).toMatchObject({ status: 'draft', scheduledByAgentKeyId: null });
    const both = { posts: [], spread: { post_ids: [post], from: at(2), to: at(3) } };
    expect((await call('schedule_posts', both)).error).toBeDefined();
  });

  it('puts published posts up for sale', async () => {
    await world.prisma.pricePreset.create({
      data: { id: 'p', userId: 'artist', price: 1, minPrice: 100, maxPrice: 200 },
    });
    const sold = await makePost({ status: 'published', deviationUrl: 'https://da/1' });
    const args = { post_ids: [sold, await makePost()], price_preset_id: 'p' };
    expect(await call('queue_sales', args)).toMatchObject({ done: 1, refused: 1 });
    expect((await call('queue_sales', args)).results[0]).toMatchObject({ was_queued_before: true });
    const [item] = await world.prisma.saleQueue.findMany();
    expect(item.price).toBeGreaterThanOrEqual(100);
    expect((await call('queue_sales', { ...args, price_preset_id: 'x' })).error).toContain(
      'preset'
    );
  });

  it('changes the schedule of an automation', async () => {
    await world.prisma.automation.create({
      data: { id: 'a', userId: 'artist', name: 'Daily', enabled: false, jitterMaxSeconds: 0 },
    });
    const change = (args: object) => call('update_automation', { automation_id: 'a', ...args });
    expect((await change({ enabled: true })).error).toContain('Add a time');
    const schedule = [
      { posts: 2, times: ['09:00', '18:00'], days: ['monday'] },
      { posts: 1, every_minutes: 60 },
    ];
    const changed = await change({ schedule, enabled: true });
    expect(changed).toMatchObject({
      enabled: true,
      status: 'on',
      does: '4 posts every Monday, 2 each at 09:00 and 18:00; 1 post every hour. Oldest first.',
      next_run: expect.any(String),
    });
    expect(Date.parse(changed.next_run)).toBeGreaterThan(Date.now() + HOUR_MS - 1000);
    const rules = await world.prisma.automationScheduleRule.findMany();
    expect((await change({ schedule })).schedule).toEqual(changed.schedule);
    expect(await world.prisma.automationScheduleRule.findMany()).toEqual(rules);
    expect((await change({ schedule: [schedule[1]] })).schedule).toHaveLength(1);
    expect((await change({ schedule: [{ posts: 1 }] })).error).toContain('either times');
    expect(
      (await call('update_automation', { automation_id: 'x', enabled: true })).error
    ).toContain('not found');
  });

  describe('publish requests', () => {
    const ask = (ids: string[], request_id = 'r') =>
      call('request_publish_now', { request_id, post_ids: ids });
    const list = async (query = '') => (await person('GET', query)).body;

    it('publishes what was asked after one approval', async () => {
      const post = await makePost();
      await world.prisma.deviationFileVariant.create({
        data: {
          deviationFileId: (await world.prisma.deviationFile.findMany())[0].id,
          width: 400,
          storageKey: 'small',
        },
      });
      const asked = await ask([post, await makePost({ status: 'published' })]);
      expect(asked).toMatchObject({ state: 'waiting', refused: [{ reason: expect.any(String) }] });
      expect(await ask([post], 'second')).toMatchObject({ state: 'not_created' });
      expect(queue.publishDeviationNow).not.toHaveBeenCalled();

      expect((await person('GET', '/count')).body).toEqual({ waiting: 1 });
      const [row] = (await list()).items;
      expect(row.posts[0]).toMatchObject({
        state: 'ready',
        picture: 'https://pictures.example/small',
        by: null,
      });
      expect((await person('POST', `/${row.id}/approve`, 'other')).status).toBe(404);
      const approved = await person('POST', `/${row.id}/approve`);
      expect(approved.body).toMatchObject({ state: 'done', decidedBy: 'artist' });
      expect((await person('POST', `/${row.id}/approve`)).status).toBe(409);
      expect((await person('POST', `/${row.id}/refuse`)).status).toBe(409);
      expect(queue.publishDeviationNow).toHaveBeenCalledTimes(1);
      expect(await call('get_request', { request_id: 'r' })).toMatchObject({
        state: 'done',
        posts: [{ status: 'publishing' }],
      });
    });

    it('leaves a post to recovery if the queue is down after the approval', async () => {
      const post = await makePost();
      await ask([post]);
      queue.publishDeviationNow.mockRejectedValueOnce(new Error('Queue is down'));
      const [row] = (await list()).items;
      expect((await person('POST', `/${row.id}/approve`)).status).toBe(200);
      const saved = await getPost(post);
      expect(saved.status).toBe('publishing');
      expect(Date.now() - saved.actualPublishAt.getTime()).toBeLessThan(5000);
    });

    it('ends with a change, a refusal, its time and its key', async () => {
      const ids = [];
      for (const requestId of ['changed', 'refused', 'late', 'key']) {
        const post = await makePost();
        await ask([post], requestId);
        ids.push(post);
      }
      const rowOf = async (requestId: string) =>
        world.prisma.agentRequest.findFirst({ where: { requestId } });
      const approve = async (requestId: string) =>
        (await person('POST', `/${(await rowOf(requestId)).id}/approve`)).body.message;

      await world.prisma.deviation.update({ where: { id: ids[0] }, data: { title: 'B' } });
      expect((await list()).items.at(-1).text).toContain('ask again');
      expect(await approve('changed')).toContain('ask again');
      const refused = await person('POST', `/${(await rowOf('refused')).id}/refuse`);
      expect(refused.body.state).toBe('refused');
      const late = { where: { requestId: 'late' }, data: { expiresAt: new Date(0) } };
      await world.prisma.agentRequest.updateMany(late);
      expect(await approve('late')).toContain('expired');
      const key = { where: { id: 'k1' }, data: { permissions: [] } };
      await world.prisma.agentKey.update(key);
      expect(await approve('key')).toContain('no longer allows');

      const states = (await list()).items.map((row: any) => row.state);
      expect(states).toEqual(['cancelled', 'expired', 'refused', 'cancelled']);
      expect((await list('?state=expired')).items).toHaveLength(1);
      const first = await list('?limit=3');
      expect((await list(`?limit=3&cursor=${first.next}`)).items).toHaveLength(1);
      expect(queue.publishDeviationNow).not.toHaveBeenCalled();
    });

    it('publishes at once with a key that needs no approval', async () => {
      const key = { where: { id: 'k1' }, data: { publishNeedsApproval: false } };
      await world.prisma.agentKey.update(key);
      const post = await makePost();
      expect(await ask([post])).toMatchObject({ state: 'done' });
      expect(await ask([post])).toMatchObject({ state: 'done' });
      expect(queue.publishDeviationNow).toHaveBeenCalledTimes(1);
      expect((await list()).items[0].text).toContain('without asking');
    });
  });
});
