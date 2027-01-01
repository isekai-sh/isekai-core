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
 * The lists of posts and what people do with them, on a real Postgres and Redis.
 *
 * Needs an empty, migrated database and an empty Redis database:
 *   INTEGRATION_DATABASE_URL=postgresql://... INTEGRATION_REDIS_URL=redis://localhost:6379/15 \
 *     pnpm --filter isekai-backend exec vitest run routes/posts.postgres
 */
import 'express-async-errors';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { TAB_OF_STATE, TABS, type PostRow } from '@isekai/shared/api';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const isConfigured = vi.hoisted(() => {
  const { INTEGRATION_DATABASE_URL, INTEGRATION_REDIS_URL } = process.env;
  if (!INTEGRATION_DATABASE_URL || !INTEGRATION_REDIS_URL) return false;
  process.env.DATABASE_URL = INTEGRATION_DATABASE_URL;
  process.env.REDIS_URL = INTEGRATION_REDIS_URL;
  return true;
});
const queue = vi.hoisted(() => ({
  publishDeviationNow: vi.fn(),
  scheduleDeviation: vi.fn(),
  cancelScheduledDeviation: vi.fn(),
}));
const forecast = vi.hoisted(() => ({
  takenTimes: vi.fn(async () => [new Date('2031-01-01T10:00:00Z')]),
  countBlockedAutomations: vi.fn(async () => 2),
}));
const pause = vi.hoisted(() => ({
  assertNotPaused: vi.fn(),
  getPause: vi.fn(async () => ({ since: 'then' })),
  expectedTimes: vi.fn(async () => new Map()),
}));
vi.mock('../queues/deviation-publisher.js', () => queue);
vi.mock('../lib/forecast.js', () => forecast);
vi.mock('../lib/pause.js', () => pause);
vi.mock('../lib/upload-service.js', () => ({ getPublicUrl: (key: string) => `/s/${key}` }));
vi.mock('../lib/env.js', () => ({ env: { DRAFT_TRASH_RETENTION_DAYS: 7 } }));
vi.mock('../lib/logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const HOUR = 3_600_000;
const soon = (hours: number) => new Date(Math.ceil(Date.now() / 60_000) * 60_000 + hours * HOUR);
const day = (number: number) => new Date(Date.UTC(2026, 0, number));

describe.skipIf(!isConfigured)('posts', () => {
  let prisma: any;
  let redis: any;
  let server: Server;
  let base: string;
  let session: object;
  let count = 0;

  async function api(method: string, path: string, body?: unknown, userId = 'artist') {
    const response = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', 'x-user': userId },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {
      code: response.status,
      headers: response.headers,
      body: (await response.json()) as any,
    };
  }
  const act = async (action: string, body: object) => (await api('POST', `/${action}`, body)).body;
  const list = async (query: string) => (await api('GET', `/?${query}`)).body;
  const titles = async (query: string) =>
    (await list(query)).items.map((post: PostRow) => post.title);
  const row = async (id: string): Promise<PostRow> => (await list(`ids=${id}`)).items[0];
  const stored = (id: string) =>
    prisma.deviation.findUnique({
      where: { id },
      include: { files: true, subscriptionQueues: { orderBy: { idempotencyKey: 'asc' } } },
    });

  async function addPost(fields: Record<string, any> = {}, files: object[] = [{}]) {
    const id = fields.id ?? `post-${++count}`;
    const { jobs = [], ...rest } = fields;
    const isLookedAt = !['review', 'trashed'].includes(rest.status);
    await prisma.deviation.create({
      data: {
        id,
        userId: 'artist',
        title: id,
        status: 'draft',
        curationStatus: 'curated',
        curatedAt: isLookedAt ? day(1) : null,
        ...rest,
        files: {
          create: files.map((file, index) => ({
            id: `${id}-${index + 1}`,
            originalFilename: 'a.png',
            storageKey: `${id}-${index + 1}.png`,
            storageUrl: 'x',
            mimeType: 'image/png',
            fileSize: 1,
            sortOrder: index,
            ...file,
          })),
        },
        subscriptionQueues: {
          create: jobs.map((job: object, index: number) => ({
            userId: rest.userId ?? 'artist',
            targetTierName: 'Tall',
            targetTierNames: ['Tall'],
            idempotencyKey: `${id}-${index}`,
            ...job,
          })),
        },
      },
    });
    return id as string;
  }

  beforeAll(async () => {
    ({ prisma } = await import('../db/index.js'));
    redis = (await import('../lib/redis-client.js')).RedisClientManager.getConnection();
    const { postsRouter } = await import('./posts.js');
    const { deviationsRouter } = await import('./deviations.js');
    const { errorHandler } = await import('../middleware/error.js');
    const app = express();
    app.use(express.json(), (req: any, _res, next) => {
      req.user = { id: req.headers['x-user'] };
      req.session = session;
      next();
    });
    app.use('/old', deviationsRouter);
    app.use(postsRouter);
    app.use(errorHandler);
    await new Promise<void>((resolve) => (server = app.listen(0, '127.0.0.1', resolve)));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const id of ['artist', 'other']) {
      await prisma.user.create({
        data: {
          id,
          deviantartId: id,
          username: id,
          accessToken: 'x',
          refreshToken: 'x',
          tokenExpiresAt: new Date(),
          refreshTokenExpiresAt: new Date(),
        },
      });
    }
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    session = {};
    await prisma.$executeRawUnsafe('TRUNCATE deviations, automations, agent_keys CASCADE');
    await prisma.user.updateMany({ data: { postingPausedAt: null } });
    await redis.flushdb();
    const { AppError } = await import('../middleware/error.js');
    pause.assertNotPaused.mockImplementation(async (id: string) => {
      const user = await prisma.user.findUnique({ where: { id } });
      if (user.postingPausedAt) throw new AppError(409, 'Paused', { code: 'posting_paused' });
    });
  });

  afterAll(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE users, deviations, automations CASCADE');
    await redis.flushdb();
    await redis.quit();
    await prisma.$disconnect();
    server.closeAllConnections();
    server.close();
  });

  // -------------------------------------------------------------------------
  // Lists
  // -------------------------------------------------------------------------

  /** Every page of a list, with `between` after each. */
  async function walk(query: string, between: (page: number) => Promise<unknown> = async () => {}) {
    const ids: string[] = [];
    let cursor = '';
    for (let page = 1; page < 100; page++) {
      const { items, next } = await list(`${query}${cursor && `&cursor=${cursor}`}`);
      ids.push(...items.map((post: PostRow) => post.id));
      if (!next) return ids;
      cursor = next;
      await between(page);
    }
    throw new Error('The list does not end');
  }

  it('has each post in the one tab of its state, in lists, ids, counts and filters', async () => {
    const pick = <T>(...options: T[]) => options[Math.floor(Math.random() * options.length)];
    const maybe = (date: Date) => pick(null, date);
    for (let index = 0; index < 250; index++) {
      const someDay = () => day(pick(1, 2, 3, 4, 5, 6));
      await addPost({
        userId: pick('artist', 'artist', 'artist', 'other'),
        status: pick<string>(
          ...['review', 'draft', 'draft', 'draft', 'stashed', 'scheduled', 'uploading'],
          ...['publishing', 'published', 'failed', 'trashed']
        ),
        createdAt: someDay(),
        curatedAt: maybe(someDay()),
        curationStatus: pick('curated', 'uncurated', null),
        ingestSource: pick('manual', 'direct_to_draft'),
        actualPublishAt: maybe(someDay()),
        publishedAt: maybe(someDay()),
        failedAt: maybe(someDay()),
        discardedAt: maybe(someDay()),
        stashOnly: pick(true, false),
        executionLockId: pick(null, null, 'worker'),
        executionLockedAt: new Date(),
        jobs: Array.from({ length: pick(0, 0, 1, 2, 3) }, () => ({
          status: pick(
            'pending',
            'processing',
            'completed',
            'failed',
            'needs_attention',
            'skipped'
          ),
          dryRun: pick(true, false),
        })),
      });
    }
    // And every pair of jobs that a post for subscribers can have
    const jobs = ['pending', 'failed', 'completed', 'skipped'].flatMap((status) =>
      [true, false].map((dryRun) => ({ status, dryRun }))
    );
    for (const [index, job] of jobs.entries()) {
      await addPost({ jobs: [job] });
      for (const other of jobs.slice(index)) await addPost({ jobs: [job, other] });
    }
    const { postState, isUnchecked, postRowSelect, tabWhere } = await import('../lib/post-row.js');
    const posts = await prisma.deviation.findMany({
      where: { userId: 'artist' },
      select: postRowSelect,
    });
    const counts = (await api('GET', '/counts')).body;

    for (const tab of TABS) {
      const expected = posts
        .filter((post: any) => TAB_OF_STATE[postState(post)] === tab)
        .map((post: any) => post.id)
        .sort();
      expect(expected.length).toBeGreaterThan(0);

      const ids = await walk(`tab=${tab}&limit=7`);
      expect([...ids].sort()).toEqual(expected);
      expect((await list(`tab=${tab}&limit=1`)).total).toBe(expected.length);
      expect((await api('GET', `/ids?tab=${tab}`)).body).toEqual({ ids, cut: false });
      expect(await walk(`tab=${tab}&limit=9&sort=oldest`)).toEqual(
        tab === 'coming' ? ids : [...ids].reverse()
      );
      const byPrisma = await prisma.deviation.findMany({ where: tabWhere('artist', tab) });
      expect(byPrisma.map((post: any) => post.id).sort()).toEqual(expected);
      expect(counts[tab]).toEqual({
        total: expected.length,
        newest: tab === 'coming' ? ids.at(-1) : ids[0],
      });
    }

    const unchecked = posts
      .filter((post: any) => postState(post) === 'ready' && isUnchecked(post))
      .map((post: any) => post.id)
      .sort();
    expect((await walk('tab=ready&unchecked=1&limit=5')).sort()).toEqual(unchecked);
    expect(counts.unchecked).toBe(unchecked.length);
    expect(counts.blockedAutomations).toBe(2);
    expect(counts.paused).toBeNull();
  });

  it('sorts each tab by its own date', async () => {
    const pair = async (status: string, field: string, extra = {}) => {
      await addPost({
        id: `${status}-early`,
        status,
        createdAt: day(9),
        ...extra,
        [field]: day(1),
      });
      await addPost({ id: `${status}-late`, status, createdAt: day(1), ...extra, [field]: day(9) });
    };
    await pair('review', 'createdAt');
    await pair('draft', 'curatedAt');
    await pair('scheduled', 'actualPublishAt');
    await pair('published', 'publishedAt');
    await pair('failed', 'failedAt');
    await pair('trashed', 'discardedAt');

    expect(await titles('tab=review')).toEqual(['review-late', 'review-early']);
    expect(await titles('tab=ready')).toEqual(['draft-late', 'draft-early']);
    expect(await titles('tab=coming')).toEqual(['scheduled-early', 'scheduled-late']);
    expect(await titles('tab=published')).toEqual(['published-late', 'published-early']);
    expect(await titles('tab=failed')).toEqual(['failed-late', 'failed-early']);
    expect(await titles('tab=trash')).toEqual(['trashed-late', 'trashed-early']);
  });

  it('pages stay complete while posts are added and removed', async () => {
    const ids: string[] = [];
    // Many at the same moment, as from one generator run
    for (let index = 0; index < 60; index++) {
      ids.push(await addPost({ status: 'review', createdAt: day(1 + Math.floor(index / 20)) }));
    }
    const gone: string[] = [];
    const seen = await walk('tab=review&limit=7', async (page) => {
      await addPost({ status: 'review', createdAt: day(20 + page) });
      const [first] = await prisma.deviation.findMany({
        where: { status: 'review', createdAt: { lt: day(10) }, id: { notIn: gone } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 1,
      });
      // One of an earlier page, so nothing may move up into the gap
      gone.push(first.id);
      await act('reject', { ids: [first.id] });
    });

    expect(new Set(seen).size).toBe(seen.length);
    expect([...seen].sort()).toEqual([...ids].sort());
  });

  it('gives what is newer than a post, also after that post left the tab', async () => {
    const old = await addPost({ status: 'review', createdAt: day(1) });
    const known = await addPost({ status: 'review', createdAt: day(2) });
    const added = await addPost({ status: 'review', createdAt: day(3) });

    await act('keep', { ids: [known] });

    const newer = await list(`tab=review&newerThan=${known}`);
    expect(newer.items.map((post: PostRow) => post.id)).toEqual([added]);
    expect(newer.total).toBe(2);
    expect((await list(`tab=review&newerThan=deleted`)).items).toEqual([]);
    expect(old).toBeDefined();
  });

  it('finds titles and tags in any case, and takes signs as they are (FL4)', async () => {
    await addPost({ title: 'Moonlit Garden', tags: ['Forest'] });
    await addPost({ title: '100% cotton_dress', tags: ['deep forest'] });
    await addPost({ title: 'Garden of another artist', userId: 'other' });

    expect(await titles('q=garden')).toEqual(['Moonlit Garden']);
    expect(await titles('q=FOREST')).toEqual(['100% cotton_dress', 'Moonlit Garden']);
    // A word of a tag with several, and words from the title and the tags together
    expect(await titles('q=deep')).toEqual(['100% cotton_dress']);
    expect(await titles('q=garden%20forest')).toEqual(['Moonlit Garden']);
    expect(await titles('q=garden%20deep')).toEqual([]);
    expect(await titles('q=100%25')).toEqual(['100% cotton_dress']);
    expect(await titles('q=n_d')).toEqual(['100% cotton_dress']);
    expect(await titles('q=t_g')).toEqual([]);
    expect(await titles('q=garden&tab=published')).toEqual([]);
  });

  it('refuses a cursor of another list, and wrong parameters', async () => {
    await addPost();
    await addPost();
    const { next } = await list('tab=ready&limit=1');
    expect((await api('GET', `/?tab=review&cursor=${next}`)).code).toBe(400);
    expect((await api('GET', '/?tab=drafts')).code).toBe(400);
    expect((await api('GET', '/?cursor=x')).code).toBe(400);
  });

  it('gives chosen posts in the order of the ids, without those of others', async () => {
    const [first, second] = [await addPost(), await addPost()];
    const other = await addPost({ userId: 'other' });
    const { items } = await list(`ids=${second},${other},${first},gone`);
    expect(items.map((post: PostRow) => post.id)).toEqual([second, first]);
  });

  it('gives the times that are taken', async () => {
    const { body } = await api('GET', '/times?from=2031-01-01T00:00:00Z&to=2031-01-02T00:00:00Z');
    expect(body).toEqual({ times: ['2031-01-01T10:00:00.000Z'] });
    expect(
      (await api('GET', '/times?from=2031-01-02T00:00:00Z&to=2031-01-01T00:00:00Z')).code
    ).toBe(400);
  });

  // -------------------------------------------------------------------------
  // One post
  // -------------------------------------------------------------------------

  it('adds a post to Ready or to Review', async () => {
    const ready = await api('POST', '/', {
      title: ' New ',
      tags: ['a', 'A', ' b '],
      destination: 'ready',
      uploadId: 'upload',
    });
    expect(ready.code).toBe(201);
    expect(ready.body).toMatchObject({ title: 'New', tags: ['a', 'b'], state: 'ready' });
    expect(ready.body).toMatchObject({ lookedAt: true, canEdit: true });
    const review = await api('POST', '/', {
      title: 'R',
      destination: 'review',
      uploadId: 'upload',
    });
    expect(review.body).toMatchObject({ state: 'review', keptAt: null });
    expect((await list('upload=upload')).total).toBe(2);
  });

  it('saves the panel, and shows a change from elsewhere instead of overwriting it', async () => {
    const id = await addPost({ isMature: true, matureLevel: 'strict' });
    const { version } = (await api('GET', `/${id}`)).body;

    const saved = await api('PATCH', `/${id}`, {
      version,
      title: 'Mine',
      isMature: false,
      watermark: true,
      folderIds: ['F'],
      onePostPerFile: true,
    });
    expect(saved.body).toMatchObject({
      title: 'Mine',
      isMature: false,
      matureLevel: null,
      watermark: true,
      folderIds: ['F'],
      onePostPerFile: true,
    });

    const late = await api('PATCH', `/${id}`, { version, title: 'Theirs' });
    expect(late.code).toBe(409);
    expect(late.body).toMatchObject({ code: 'changed', post: { title: 'Mine' } });
    expect(late.body.post.version).toBe(saved.body.version);
    expect((await stored(id)).title).toBe('Mine');
  });

  it('names the account of a post only to a session that has it', async () => {
    const id = await addPost({ userId: 'other', title: 'Secret' });
    expect((await api('GET', `/${id}`)).code).toBe(404);
    expect((await api('PATCH', `/${id}`, { version: day(1).toISOString() })).code).toBe(404);

    const signedIn = (userId: string, addedAt: Date) => ({
      userId,
      addedAt: addedAt.toISOString(),
    });
    const now = new Date();
    // The login of the other one is too long ago
    session = { accounts: [signedIn('artist', now), signedIn('other', day(-400))] };
    expect((await api('GET', `/${id}`)).code).toBe(404);

    session = { accounts: [signedIn('artist', now), signedIn('other', now)] };
    const { code, body } = await api('GET', `/${id}`);
    expect(code).toBe(409);
    expect(body).toMatchObject({ code: 'other_account', accountId: 'other' });
    expect(JSON.stringify(body)).not.toContain('Secret');
  });

  // -------------------------------------------------------------------------
  // Review and Trash
  // -------------------------------------------------------------------------

  it('keeps posts with tags: all of a post or nothing, and takes it back', async () => {
    const fromReview = await addPost({ status: 'review', tags: ['Cat'] });
    const unchecked = await addPost({ curationStatus: 'uncurated', curatedAt: null });
    const checked = await addPost();
    const scheduled = await addPost({ status: 'scheduled', tags: ['x'] });
    const other = await addPost({ userId: 'other', status: 'review' });
    const ids = [fromReview, unchecked, checked, scheduled, other];

    const { posts, refused, before } = await act('keep', { ids, addTags: ['cat', 'new'] });

    expect(posts.map((post: PostRow) => [post.id, post.state, post.lookedAt, post.tags])).toEqual([
      [fromReview, 'ready', true, ['Cat', 'new']],
      [unchecked, 'ready', true, ['cat', 'new']],
      [checked, 'ready', true, ['cat', 'new']],
    ]);
    expect(posts[2].keptAt).toBe(day(1).toISOString());
    expect(refused).toEqual([
      { id: other, title: null, reason: 'It was deleted' },
      { id: scheduled, title: scheduled, reason: 'It has a time. Unschedule it first' },
    ]);
    // A refused post did not get the tags either
    expect(await stored(scheduled)).toMatchObject({ status: 'scheduled', tags: ['x'] });

    const undone = await act('undo-keep', { items: before });
    expect(undone.posts.map((post: PostRow) => [post.state, post.lookedAt, post.tags])).toEqual([
      ['review', false, ['Cat']],
      ['ready', false, []],
      ['ready', true, []],
    ]);
  });

  it('keeps nothing if the database fails halfway', async () => {
    const ids = [await addPost({ status: 'review' }), await addPost({ status: 'review' })];
    await prisma.$executeRawUnsafe(
      `CREATE FUNCTION fail_update() RETURNS trigger AS 'BEGIN IF NEW.id = ''${ids[1]}'' THEN RAISE EXCEPTION ''broken''; END IF; RETURN NEW; END' LANGUAGE plpgsql`
    );
    await prisma.$executeRawUnsafe(
      'CREATE TRIGGER broken BEFORE UPDATE ON deviations FOR EACH ROW EXECUTE FUNCTION fail_update()'
    );
    const silent = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await api('POST', '/keep', { ids, addTags: ['new'] })).code).toBe(500);
    } finally {
      await prisma.$executeRawUnsafe('DROP FUNCTION fail_update() CASCADE');
      silent.mockRestore();
    }
    for (const id of ids) expect(await stored(id)).toMatchObject({ status: 'review', tags: [] });
  });

  it.each(['review', 'ready'])('rejects from %s to Trash and restores to there', async (from) => {
    const id = await addPost({ status: from === 'review' ? 'review' : 'draft' });

    const { posts } = await act('reject', { ids: [id] });

    expect(posts[0]).toMatchObject({ state: 'trash', trashUntil: expect.any(String) });
    expect((await stored(id)).files).toHaveLength(1);
    expect(await prisma.storageDeletion.count()).toBe(0);
    expect((await act('restore', { ids: [id] })).posts[0].state).toBe(from);
  });

  it('does not reject a post that may be live, waits for the helper or goes out', async () => {
    const ids = [
      await addPost({}, [{ publishState: 'unknown' }]),
      await addPost({ jobs: [{}] }),
      await addPost({
        status: 'publishing',
        executionLockId: 'worker',
        executionLockedAt: new Date(),
      }),
    ];
    const { posts, refused } = await act('reject', { ids });
    expect(posts).toEqual([]);
    expect(refused.map(({ code, reason }: any) => code ?? reason)).toEqual([
      'may_be_live',
      'It waits for your browser helper',
      'being_published',
    ]);
  });

  it('either keeps or rejects a post', async () => {
    const id = await addPost({ status: 'review' });
    const results = await Promise.all([act('keep', { ids: [id] }), act('reject', { ids: [id] })]);
    // Reject also works from Ready, so the last one wins
    expect(['ready', 'trash']).toContain((await row(id)).state);
    expect(results.flatMap(({ posts }) => posts).length).toBeGreaterThan(0);
  });

  it('works on 500 posts in parts of 100', async () => {
    const ids: string[] = [];
    for (let index = 0; index < 500; index++) ids.push(await addPost({ status: 'review' }));
    expect((await api('POST', '/keep', { ids })).code).toBe(400);

    for (let from = 0; from < 500; from += 100) {
      const part = ids.slice(from, from + 100);
      expect((await act('keep', { ids: part, addTags: ['new'] })).posts).toHaveLength(100);
      const items = part.map((id, index) => ({ id, at: soon(from + index + 1).toISOString() }));
      expect((await act('schedule', { items })).posts).toHaveLength(100);
    }
    expect((await list('tab=coming')).total).toBe(500);
    expect(queue.scheduleDeviation).toHaveBeenCalledTimes(500);

    // More than 600 in a minute are refused before anything changes, moving is free
    const more = await Promise.all(Array.from({ length: 101 }, () => addPost()));
    const at = soon(1).toISOString();
    const schedule = (some: string[]) =>
      api('POST', '/schedule', { items: some.map((id) => ({ id, at })) });
    expect((await schedule(more.slice(0, 100))).code).toBe(200);
    const refused = await schedule(more.slice(100));
    expect(refused.code).toBe(429);
    expect(refused.body).toMatchObject({ code: 'limit' });
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await stored(more[100])).status).toBe('draft');
    expect((await schedule(ids.slice(0, 100))).code).toBe(200);
  }, 120_000);

  // -------------------------------------------------------------------------
  // Text
  // -------------------------------------------------------------------------

  it('edits several posts and takes it back', async () => {
    const first = await addPost({ tags: ['Old', 'same'], description: 'Was', galleryIds: ['A'] });
    const scheduled = await addPost({ status: 'scheduled', tags: [] });
    const published = await addPost({ status: 'published' });

    const { posts, refused, before } = await act('edit', {
      ids: [first, scheduled, published],
      addTags: ['new'],
      removeTags: ['OLD'],
      folderIds: ['B'],
      description: '',
    });

    expect(posts.map((post: PostRow) => post.tags)).toEqual([['same', 'new'], ['new']]);
    expect(refused).toEqual([
      expect.objectContaining({ id: published, reason: expect.stringContaining('published') }),
    ]);
    expect(await stored(first)).toMatchObject({ description: null, galleryIds: ['B'] });
    await act('undo-edit', { items: before });
    expect(await stored(first)).toMatchObject({
      tags: ['Old', 'same'],
      description: 'Was',
      galleryIds: ['A'],
    });
  });

  // -------------------------------------------------------------------------
  // Going out
  // -------------------------------------------------------------------------

  it('schedules for the exact minute a person chose, also in one minute, and undoes it', async () => {
    const key = await prisma.agentKey.create({
      data: { userId: 'artist', name: 'K', keyHash: 'h', keyPrefix: 'k', expiresAt: soon(1) },
    });
    const ready = await addPost();
    const byAgent = await addPost({
      status: 'scheduled',
      scheduledAt: soon(5),
      actualPublishAt: soon(5.05),
      jitterSeconds: 180,
      scheduledByAgentKeyId: key.id,
    });
    const at = soon(0).toISOString();

    const { posts, before } = await act('schedule', {
      items: [ready, byAgent].map((id) => ({ id, at })),
    });

    for (const post of posts) {
      expect(post).toMatchObject({ state: 'scheduled', by: { type: 'you' } });
      expect([post.goesOutAt, post.goesOutBy]).toEqual([at, at]);
    }
    expect(await stored(byAgent)).toMatchObject({ jitterSeconds: 0, scheduledByAgentKeyId: null });
    expect(before).toEqual([
      { id: ready, at: null },
      { id: byAgent, at: soon(5).toISOString() },
    ]);

    const undone = await act('unschedule', { ids: [ready] });
    expect(undone.posts[0]).toMatchObject({ state: 'ready', goesOutAt: null });
    expect(undone.before).toEqual([{ id: ready, at }]);
  });

  it('refuses a time that has passed, and only for that post', async () => {
    const [good, bad] = [await addPost(), await addPost()];
    const { posts, refused } = await act('schedule', {
      items: [
        { id: bad, at: new Date(Date.now() - 120_000).toISOString() },
        { id: good, at: soon(1).toISOString() },
      ],
    });
    expect(posts.map((post: PostRow) => post.id)).toEqual([good]);
    expect(refused).toEqual([{ id: bad, title: bad, reason: expect.stringContaining('passed') }]);
  });

  it('publishes failed and ready posts, and nothing while posting is paused', async () => {
    const failed = await addPost({ status: 'failed', errorMessage: 'HTTP 503', retryCount: 3 });
    await prisma.user.update({ where: { id: 'artist' }, data: { postingPausedAt: new Date() } });
    const paused = await api('POST', '/publish', { ids: [failed] });
    expect(paused.code).toBe(409);
    expect(paused.body.code).toBe('posting_paused');
    const answer = await addPost({ status: 'failed' }, [{ publishState: 'unknown' }]);
    expect((await api('POST', `/old/${answer}/publish-again`, {})).code).toBe(409);
    expect((await stored(answer)).files[0].publishState).toBe('unknown');
    expect((await api('GET', '/counts')).body.paused).toEqual({ since: 'then' });

    await prisma.user.update({ where: { id: 'artist' }, data: { postingPausedAt: null } });
    const { posts, refused } = await act('publish', { ids: [failed, answer] });
    expect(posts[0]).toMatchObject({ state: 'sending', problem: null });
    expect(refused[0].code).toBe('may_be_live');
    expect(queue.publishDeviationNow).toHaveBeenCalledTimes(1);
  });

  it('loses no post and no date when the queue is down', async () => {
    const silent = vi.spyOn(console, 'error').mockImplementation(() => {});
    const down = () => Promise.reject(new Error('Queue is down'));
    queue.scheduleDeviation.mockImplementation(down);
    queue.publishDeviationNow.mockImplementation(down);
    const planned = { status: 'scheduled', scheduledAt: soon(5), actualPublishAt: soon(5) };
    const [ready, failed, moved, sent, withJob] = [
      await addPost(),
      await addPost({ status: 'failed', failedAt: day(1) }),
      await addPost(planned),
      await addPost(planned),
      await addPost({ stashItemId: '9', jobs: [{ status: 'failed' }] }),
    ];
    const at = soon(9).toISOString();

    const { posts, refused } = await act('schedule', {
      items: [ready, failed, moved, withJob].map((id) => ({ id, at })),
    });
    const published = await act('publish', { ids: [sent] });
    silent.mockRestore();
    queue.scheduleDeviation.mockReset();
    queue.publishDeviationNow.mockReset();

    // Recovery publishes this one when it is due
    expect(posts).toMatchObject([{ id: moved, state: 'scheduled', goesOutAt: at }]);
    expect(refused.map(({ id }: any) => id)).toEqual([ready, failed, withJob]);
    expect(published.refused).toHaveLength(1);
    expect((await row(ready)).state).toBe('ready');
    // Not Ready, where an automation would take it
    expect((await row(failed)).state).toBe('failed');
    expect(await row(withJob)).toMatchObject({ state: 'failed', audience: { tiers: ['Tall'] } });
    expect(await row(sent)).toMatchObject({
      state: 'scheduled',
      goesOutAt: soon(5).toISOString(),
    });
  });

  it('never lets a post that is being checked go out again', async () => {
    const id = await addPost(
      { status: 'scheduled', scheduledAt: soon(1), actualPublishAt: soon(1) },
      [{ publishState: 'unknown' }]
    );
    const items = [{ id, at: soon(2).toISOString() }];
    expect((await act('schedule', { items })).refused[0].code).toBe('may_be_live');
    expect((await act('publish', { ids: [id] })).refused[0].code).toBe('may_be_live');

    const { posts } = await act('unschedule', { ids: [id] });
    expect(posts[0]).toMatchObject({ state: 'failed', problem: { fix: 'answer' } });
  });

  it('puts failed posts and posts that wait for the helper back to Ready', async () => {
    const failed = await addPost({ status: 'failed', errorMessage: 'HTTP 503' });
    const failedForSome = await addPost({ stashItemId: '9', jobs: [{ status: 'failed' }] });
    const waiting = await addPost({ jobs: [{ status: 'completed' }, { dryRun: false }] });
    const inBrowser = await addPost({ jobs: [{ status: 'processing', lockedAt: new Date() }] });
    expect((await row(failedForSome)).state).toBe('failed');
    expect((await row(waiting)).state).toBe('waiting_helper');

    const { posts, refused } = await act('to-ready', {
      ids: [failed, failedForSome, waiting, inBrowser],
    });

    expect(posts.map((post: PostRow) => post.state)).toEqual(['ready', 'ready', 'ready']);
    expect(refused).toMatchObject([{ id: inBrowser, reason: expect.stringContaining('browser') }]);
    expect((await row(inBrowser)).state).toBe('waiting_helper');
    const jobs = (await stored(waiting)).subscriptionQueues.map((job: any) => job.status);
    expect(jobs).toEqual(['completed', 'skipped']);
  });

  it('deletes for good, and a post that may be live only alone after the warning', async () => {
    const draft = await addPost();
    const unsure = await addPost({ status: 'failed' }, [{ publishState: 'unknown' }]);

    const first = await act('remove', { ids: [draft, unsure] });
    expect(first.posts).toMatchObject([{ id: draft, state: 'ready' }]);
    expect(first.refused).toMatchObject([{ id: unsure, code: 'may_be_live' }]);
    expect(await stored(draft)).toBeNull();

    expect((await api('POST', '/remove', { ids: [unsure, 'x'], mayBeLive: true })).code).toBe(400);
    expect((await act('remove', { ids: [unsure], mayBeLive: true })).posts).toHaveLength(1);
    expect(await stored(unsure)).toBeNull();
  });

  it('either deletes or publishes a post, not both', async () => {
    const id = await addPost({ status: 'failed' });
    const [removed, published] = await Promise.all([
      act('remove', { ids: [id] }),
      act('publish', { ids: [id] }),
    ]);
    expect(removed.posts.length + published.posts.length).toBe(1);
    expect((await stored(id)) === null).toBe(removed.posts.length === 1);
  });

  // -------------------------------------------------------------------------
  // Subscribers
  // -------------------------------------------------------------------------

  const retry = (id: string) => api('POST', `/${id}/retry-subscriber`);

  it('retries a post for subscribers with the copy it has', async () => {
    const id = await addPost({
      stashItemId: '900',
      jobs: [
        { status: 'completed' },
        { status: 'failed', dryRun: false, attempts: 5, errorMessage: 'No tier' },
      ],
    });
    expect(await row(id)).toMatchObject({ state: 'failed', audience: { tiers: ['Tall'] } });

    expect((await retry(id)).body).toMatchObject({ state: 'waiting_helper', problem: null });

    expect((await stored(id)).subscriptionQueues).toMatchObject([
      { status: 'completed' },
      { status: 'pending', attempts: 0, errorMessage: null },
    ]);
    expect(queue.publishDeviationNow).not.toHaveBeenCalled();
    expect((await retry(id)).code).toBe(409);
  });

  it('uploads the private copy again if there is none, and never for everyone', async () => {
    const id = await addPost({
      jobs: [{ status: 'completed' }, { status: 'needs_attention', dryRun: false }],
    });

    expect((await retry(id)).body.state).toBe('waiting_helper');

    const post = await stored(id);
    expect(post).toMatchObject({ status: 'scheduled', stashOnly: true });
    expect(post.subscriptionQueues.map((job: any) => job.status)).toEqual(['pending', 'pending']);
    expect(queue.publishDeviationNow).toHaveBeenCalledWith(id, 'artist', 'single');
  });

  it('publishes for everyone what failed for subscribers, and keeps other private posts private', async () => {
    const forTall = await addPost({
      status: 'failed',
      stashOnly: true,
      jobs: [{ status: 'failed' }],
    });
    const onlyPrivate = await addPost({ status: 'failed', stashOnly: true });

    await api('POST', '/publish', { ids: [forTall, onlyPrivate] });

    expect(await stored(forTall)).toMatchObject({ status: 'publishing', stashOnly: false });
    expect((await stored(forTall)).subscriptionQueues).toMatchObject([{ status: 'skipped' }]);
    expect(await stored(onlyPrivate)).toMatchObject({ status: 'publishing', stashOnly: true });
  });

  it('does not retry for subscribers what may be live or did not fail for them', async () => {
    const unsure = await addPost(
      { stashItemId: '9', jobs: [{ status: 'failed', dryRun: false }] },
      [{ publishState: 'unknown' }]
    );
    expect((await retry(unsure)).body.code).toBe('may_be_live');
    expect((await retry(await addPost({ status: 'failed' }))).code).toBe(409);
    expect((await retry(await addPost({ userId: 'other' }))).code).toBe(404);
  });
});
