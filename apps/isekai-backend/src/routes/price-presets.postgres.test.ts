/*
 * Copyright (C) 2027 Isekai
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

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';

const isConfigured = vi.hoisted(() => {
  const { INTEGRATION_DATABASE_URL } = process.env;
  if (!INTEGRATION_DATABASE_URL) return false;
  process.env.DATABASE_URL = INTEGRATION_DATABASE_URL;
  return true;
});

describe.skipIf(!isConfigured)('price presets', () => {
  let prisma: any;
  let routers: Record<string, any>;

  async function call(
    router: string,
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
      await layer.route.stack.at(-1).handle({ user: { id: 'artist' }, params, body, query }, res);
    } catch (error: any) {
      return { code: error.statusCode ?? 500, body: { message: error.message } as any };
    }
    return { code, body: response };
  }

  beforeAll(async () => {
    ({ prisma } = await import('../db/index.js'));
    routers = {
      presets: (await import('./price-presets.js')).pricePresetsRouter,
      sales: (await import('./sale-queue.js')).saleQueueRouter,
    };
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  beforeEach(async () => {
    await prisma.saleQueue.deleteMany();
    await prisma.deviation.deleteMany();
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

  const newPreset = async (body: object) =>
    (await call('presets', 'post', '/', { body: { name: 'p', ...body } })).body;

  async function newPost() {
    const post = await prisma.deviation.create({
      data: {
        userId: 'artist',
        title: 't',
        status: 'published',
        deviationUrl: 'https://example.com/art',
      },
    });
    return post.id as string;
  }

  async function queue(pricePresetId: string) {
    const deviationId = await newPost();
    const result = await call('sales', 'post', '/', {
      body: { deviationIds: [deviationId], pricePresetId },
    });
    const item = await prisma.saleQueue.findUnique({ where: { deviationId } });
    return { ...result, item };
  }

  const listed = async () =>
    (await call('presets', 'get', '/')).body.presets.map((preset: any) => preset.id);

  it('saves a range preset changed to fixed, and new sales use the fixed price', async () => {
    const preset = await newPreset({ minPrice: 3000, maxPrice: 10000 });

    const saved = await call('presets', 'patch', '/:id', {
      params: { id: preset.id },
      body: { price: 2500, minPrice: null, maxPrice: null },
    });

    expect(saved.body).toMatchObject({ price: 2500, minPrice: null, maxPrice: null });
    expect((await queue(preset.id)).item.price).toBe(2500);
  });

  it('archives a preset with past sales and takes it out of use', async () => {
    const preset = await newPreset({ price: 2500, isDefault: true });
    const sold = await queue(preset.id);
    await prisma.saleQueue.update({ where: { id: sold.item.id }, data: { status: 'completed' } });
    const automation = await prisma.automation.create({
      data: {
        userId: 'artist',
        name: 'a',
        draftSelectionMethod: 'fifo',
        saleQueuePresetId: preset.id,
      },
    });

    const deleted = await call('presets', 'delete', '/:id', { params: { id: preset.id } });

    expect(deleted.code).toBe(204);
    expect(await listed()).toEqual([]);
    expect((await queue(preset.id)).code).toBe(404);
    const history = await call('sales', 'get', '/');
    expect(history.body.items[0]).toMatchObject({ price: 2500, pricePreset: { name: 'p' } });
    expect(await prisma.automation.findUnique({ where: { id: automation.id } })).toMatchObject({
      saleQueuePresetId: null,
    });
    expect(await prisma.pricePreset.findUnique({ where: { id: preset.id } })).toMatchObject({
      isDefault: false,
      archivedAt: expect.any(Date),
    });
  });

  it('deletes a preset that never sold anything', async () => {
    const preset = await newPreset({ price: 2500 });

    await call('presets', 'delete', '/:id', { params: { id: preset.id } });

    expect(await prisma.pricePreset.count()).toBe(0);
  });
});
