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

import { prisma } from '../db/index.js';
import { AppError } from '../middleware/error.js';

/** A saved price, or a typed one */
export type SalePrice = string | { priceCents: number };

/** One price for all posts of a call, also from a saved price with a range. */
async function priceOf(userId: string, price: SalePrice) {
  if (typeof price !== 'string') {
    return { pricePresetId: null, price: price.priceCents, currency: 'USD' };
  }
  const preset = await prisma.pricePreset.findFirst({
    where: { id: price, userId, archivedAt: null },
  });
  if (!preset) throw new AppError(404, 'Saved price not found');

  let cents = preset.price;
  if (preset.minPrice !== null && preset.maxPrice !== null) {
    const range = preset.maxPrice - preset.minPrice;
    cents = preset.minPrice + Math.floor(Math.random() * (range + 1));
  }
  return { pricePresetId: preset.id, price: cents, currency: preset.currency };
}

/** Put published posts up for sale. A post is in the queue once. */
export async function addToSaleQueue(userId: string, postIds: string[], price: SalePrice) {
  const priced = await priceOf(userId, price);

  const sellable = await prisma.deviation.findMany({
    // The browser helper opens the post on DeviantArt by its link
    where: { id: { in: postIds }, userId, status: 'published', deviationUrl: { not: null } },
    select: { id: true },
  });
  const sellableIds = sellable.map((post) => post.id);
  const notSellable = postIds.filter((id) => !sellableIds.includes(id));
  if (sellableIds.length === 0) return { added: [], alreadyQueued: [], notSellable };

  // The app does not show a skipped sale, so it does not stand in the way of a new one
  await prisma.saleQueue.deleteMany({
    where: { userId, deviationId: { in: sellableIds }, status: 'skipped' },
  });
  const existing = await prisma.saleQueue.findMany({
    where: { deviationId: { in: sellableIds } },
    select: { deviationId: true },
  });
  const queued = new Set(existing.map((item) => item.deviationId));
  const newIds = sellableIds.filter((id) => !queued.has(id));

  const created =
    newIds.length > 0
      ? await prisma.saleQueue.createManyAndReturn({
          data: newIds.map((deviationId) => ({ userId, deviationId, ...priced })),
          // Another call can have added one in the meantime
          skipDuplicates: true,
          select: { deviationId: true },
        })
      : [];
  const added = created.map((item) => item.deviationId);
  return { added, alreadyQueued: sellableIds.filter((id) => !added.includes(id)), notSellable };
}
