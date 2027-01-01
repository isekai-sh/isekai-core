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

import { PAGE_SIZE, SALE_STATES, type SaleState } from '@isekai/shared/api';
import { aSale, inMinutes, toRow } from '../rows';
import { FakeError, notFound, type Context, type Routes } from './server';

function one({ data, params }: Context) {
  const sale = data.sales.find(({ id }) => id === params.id);
  if (!sale) throw notFound();
  return sale;
}

export const saleRoutes: Routes = {
  'GET /sales': ({ data, query, now }) => {
    const state = query.get('state');
    // Waiting also holds what is being listed, like the server
    const all = data.sales.filter(
      (sale) => !state || sale.state === state || (state === 'waiting' && sale.state === 'listing')
    );
    const start = Number(query.get('cursor') ?? 0);
    const end = start + Number(query.get('limit') ?? PAGE_SIZE);
    return {
      items: all.slice(start, end),
      next: end < all.length ? String(end) : null,
      totals: Object.fromEntries(
        SALE_STATES.map((each) => [each, data.sales.filter((sale) => sale.state === each).length])
      ) as Record<SaleState, number>,
      helper: { state: 'connected', lastSeenAt: inMinutes(-3, now) },
    };
  },
  'POST /sales': ({ data, body, world, now }) => {
    const price = data.prices.find(({ id }) => id === body.savedPriceId)?.price ?? body.priceCents;
    if (!Number.isInteger(price)) {
      throw new FakeError(400, 'Enter a price', { fields: { priceCents: 'Enter a price' } });
    }
    const skipped: { id: string; reason: string }[] = [];
    let added = 0;
    for (const id of body.postIds as string[]) {
      const post = data.posts.find((candidate) => candidate.id === id);
      if (post?.state !== 'published' || post.inSales) {
        skipped.push({ id, reason: post?.inSales ? 'Already in Sales' : 'Not published' });
        continue;
      }
      post.inSales = 'waiting';
      const saleId = `sale-new-${++world.counter}`;
      const at = now.toISOString();
      data.sales.unshift(aSale({ id: saleId, post: toRow(post), priceCents: price, at }));
      added++;
    }
    return { added, skipped };
  },
  'PATCH /sales/:id': (context) =>
    Object.assign(one(context), { priceCents: context.body.priceCents }),
  'POST /sales/:id/retry': (context) =>
    Object.assign(one(context), { state: 'waiting', problem: null }),
  'POST /sales/retry-failed': ({ data }) => {
    const failed = data.sales.filter(({ state }) => state === 'failed');
    for (const sale of failed) Object.assign(sale, { state: 'waiting', problem: null });
    return { retried: failed.length };
  },
  'DELETE /sales/:id': (context) => {
    const { data } = context;
    const sale = one(context);
    data.sales = data.sales.filter((other) => other !== sale);
    const post = data.posts.find(({ id }) => id === sale.post.id);
    if (post) post.inSales = null;
    return undefined;
  },

  'GET /price-presets': ({ data }) => ({ presets: data.prices }),
  'POST /price-presets': ({ data, body, world }) => {
    const price = { currency: 'USD', isDefault: false, ...body, id: `price-${++world.counter}` };
    data.prices.push(price);
    return price;
  },
  'PATCH /price-presets/:id': ({ data, params, body }) => {
    const price = data.prices.find(({ id }) => id === params.id);
    if (!price) throw notFound();
    return Object.assign(price, body);
  },
  'DELETE /price-presets/:id': ({ data, params }) => {
    data.prices = data.prices.filter(({ id }) => id !== params.id);
    return undefined;
  },
};
