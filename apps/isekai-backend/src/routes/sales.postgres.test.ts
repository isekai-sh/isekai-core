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
 * Sales against a real Postgres. Runs when INTEGRATION_DATABASE_URL names an empty, migrated
 * database. It deletes what is in it.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';

const isConfigured = vi.hoisted(() => {
  const { INTEGRATION_DATABASE_URL } = process.env;
  if (!INTEGRATION_DATABASE_URL) return false;
  process.env.DATABASE_URL = INTEGRATION_DATABASE_URL;
  return true;
});

// The rows of posts belong to another part of the app
vi.mock('../lib/post-row.js', () => ({
  postRowsByIds: async (_userId: string, ids: string[]) => ids.map((id) => ({ id })),
}));
vi.mock('../lib/helper-state.js', () => ({
  getHelperState: async () => ({ state: 'never', lastSeenAt: null }),
  noteHelperSeen: async () => {},
}));

describe.skipIf(!isConfigured)('sales', () => {
  let prisma: any;
  let routers: Record<'sales' | 'helper', any>;

  async function call(
    router: 'sales' | 'helper',
    method: string,
    path: string,
    { params = {}, body = {}, query = {} }: Record<string, any> = {}
  ) {
    const layer = routers[router].stack.find(
      (candidate: any) => candidate.route?.path === path && candidate.route.methods[method]
    );
    let code = 200;
    let response: any;
    const res = {
      status: (value: number) => ((code = value), res),
      json: (value: unknown) => ((response = value), res),
      send: () => res,
    };
    try {
      await layer.route.stack
        .at(-1)
        .handle({ user: { id: 'artist' }, headers: {}, params, body, query }, res);
    } catch (error: any) {
      return { code: error.statusCode ?? 400, body: { message: error.message } as any };
    }
    return { code, body: response };
  }

  beforeAll(async () => {
    ({ prisma } = await import('../db/index.js'));
    routers = {
      sales: (await import('./sales.js')).salesRouter,
      helper: (await import('./sale-queue.js')).saleQueueRouter,
    };
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  beforeEach(async () => {
    await prisma.saleQueue.deleteMany();
    await prisma.deviation.deleteMany();
    await prisma.pricePreset.deleteMany();
    await prisma.user.deleteMany();
    await prisma.user.create({
      data: {
        id: 'artist',
        deviantartId: 'da-artist',
        username: 'artist',
        accessToken: 'x',
        refreshToken: 'x',
        tokenExpiresAt: new Date(),
        refreshTokenExpiresAt: new Date(),
      },
    });
  });

  async function newPosts(count: number, status = 'published') {
    const posts = await prisma.deviation.createManyAndReturn({
      data: Array.from({ length: count }, (_, index) => ({
        userId: 'artist',
        title: `Post ${index}`,
        status,
        deviationUrl: 'https://www.deviantart.com/artist/art/1',
      })),
    });
    return posts.map((post: { id: string }) => post.id);
  }

  const sell = (postIds: string[], price: object = { priceCents: 2500 }) =>
    call('sales', 'post', '/', { body: { postIds, ...price } });
  const list = async (query: object = {}) => (await call('sales', 'get', '/', { query })).body;
  const claim = async (clientId = 'one') =>
    (await call('helper', 'get', '/next', { query: { clientId } })).body.item;
  const report = (id: string, action: string, body: object = {}) =>
    call('helper', 'post', `/:id/${action}`, { params: { id }, body });
  const age = (id: string, minutes: number) =>
    prisma.saleQueue.update({
      where: { id },
      data: { lockedAt: new Date(Date.now() - minutes * 60_000) },
    });

  it('puts 120 posts up for sale and lets every one be reached (H7, H12, M11)', async () => {
    const ids = await newPosts(120);
    expect((await sell(ids.slice(0, 100))).body).toEqual({ added: 100, skipped: [] });
    expect((await sell(ids.slice(100))).body).toEqual({ added: 20, skipped: [] });

    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await list({ state: 'waiting', ...(cursor && { cursor }) });
      expect(page.totals).toEqual({ waiting: 120, listing: 0, listed: 0, failed: 0 });
      page.items.forEach((item: any) => seen.add(item.post.id));
      cursor = page.next ?? undefined;
    } while (cursor);
    expect(seen.size).toBe(120);
  });

  it('says how many were not added, and why (M12)', async () => {
    const [sold, fresh] = await newPosts(2);
    const [ready] = await newPosts(1, 'draft');
    await sell([sold]);

    const { body } = await sell([sold, fresh, ready]);

    expect(body.added).toBe(1);
    expect(body.skipped).toEqual([
      { id: sold, reason: 'Already in Sales' },
      { id: ready, reason: 'It is not published' },
    ]);
  });

  it('saves a typed price once under its name, and takes a saved one', async () => {
    const [first, second] = await newPosts(2);
    await sell([first], { priceCents: 3000, saveAs: 'Standard' });
    await sell([second], { priceCents: 3000, saveAs: 'Standard' });
    expect(await prisma.pricePreset.count()).toBe(1);

    const preset = await prisma.pricePreset.findFirst();
    const [third] = await newPosts(1);
    await sell([third], { savedPriceId: preset.id });
    const saved = await prisma.saleQueue.findFirst({ where: { deviationId: third } });
    expect(saved).toMatchObject({ price: 3000, pricePresetId: preset.id });
    expect((await sell([third], { priceCents: 50 })).code).toBe(400);
  });

  it('never gives two helpers the same sale (B10)', async () => {
    await sell(await newPosts(4));

    const claimed = await Promise.all(['a', 'b', 'c', 'd', 'e', 'f'].map((name) => claim(name)));

    const ids = claimed.filter(Boolean).map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(4);
    expect(claimed[0]?.pricePreset.currency ?? 'USD').toBe('USD');
  });

  it('takes a sale back from a helper that stopped, and refuses its late report (B10)', async () => {
    await sell(await newPosts(1));
    const first = await claim('one');
    expect(await claim('two')).toBeNull();

    await age(first.id, 31);
    // Too late, even before another helper took it
    expect((await report(first.id, 'complete')).code).toBe(409);
    const again = await claim('two');
    expect(again).toMatchObject({ id: first.id, attempts: 2, processingBy: 'two' });
    expect((await report(first.id, 'complete', { clientId: 'one' })).code).toBe(409);
    // Today's helper names nobody
    expect((await report(first.id, 'complete')).code).toBe(200);
    expect((await report(first.id, 'complete')).code).toBe(200);
  });

  it('keeps a slow job with its heartbeat', async () => {
    await sell(await newPosts(1));
    const item = await claim('one');
    await age(item.id, 29);
    expect((await report(item.id, 'heartbeat')).code).toBe(200);
    expect(await claim('two')).toBeNull();
  });

  it('gives up on a job that is never finished, and the artist can retry it', async () => {
    await sell(await newPosts(1));
    for (let attempt = 0; attempt < 3; attempt++) {
      const item = await claim();
      await age(item.id, 31);
    }
    expect(await claim()).toBeNull();

    const [failed] = (await list({ state: 'failed' })).items;
    expect(failed.problem).toBe('The browser helper stopped before it finished. Tried 3 times.');
    const retried = await call('sales', 'post', '/:id/retry', { params: { id: failed.id } });
    expect(retried.body).toMatchObject({ state: 'waiting', problem: null });
    expect(await claim()).toMatchObject({ attempts: 1 });
  });

  it('changes a price and removes only what no helper holds', async () => {
    await sell(await newPosts(2));
    const held = await claim();
    const [, waiting] = (await list()).items.sort((a: any) => (a.state === 'listing' ? -1 : 1));

    const patch = (id: string) =>
      call('sales', 'patch', '/:id', { params: { id }, body: { priceCents: 4000 } });
    expect((await patch(held.id)).code).toBe(409);
    expect((await patch(waiting.id)).body).toMatchObject({ priceCents: 4000 });
    const remove = (id: string) => call('sales', 'delete', '/:id', { params: { id } });
    expect((await remove(held.id)).code).toBe(409);
    expect((await remove(waiting.id)).code).toBe(204);
    expect(await prisma.saleQueue.count()).toBe(1);
  });
});
