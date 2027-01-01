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

/**
 * Put published posts up for sale with a price preset. All of one call get the same price, also
 * from a preset with a range. A post is in the queue once.
 */
export async function addToSaleQueue(userId: string, postIds: string[], pricePresetId: string) {
  const preset = await prisma.pricePreset.findFirst({
    where: { id: pricePresetId, userId, archivedAt: null },
  });
  if (!preset) throw new AppError(404, 'Price preset not found');

  const sellable = await prisma.deviation.findMany({
    // The browser helper opens the post on DeviantArt by its link
    where: { id: { in: postIds }, userId, status: 'published', deviationUrl: { not: null } },
    select: { id: true },
  });
  const sellableIds = sellable.map((post) => post.id);
  const notSellable = postIds.filter((id) => !sellableIds.includes(id));
  if (sellableIds.length === 0) return { added: [], alreadyQueued: [], notSellable };

  const existing = await prisma.saleQueue.findMany({
    where: { deviationId: { in: sellableIds } },
    select: { deviationId: true },
  });
  const queued = new Set(existing.map((item) => item.deviationId));
  const newIds = sellableIds.filter((id) => !queued.has(id));

  let price = preset.price;
  if (preset.minPrice !== null && preset.maxPrice !== null) {
    const range = preset.maxPrice - preset.minPrice;
    price = preset.minPrice + Math.floor(Math.random() * (range + 1));
  }

  const created =
    newIds.length > 0
      ? await prisma.saleQueue.createManyAndReturn({
          data: newIds.map((deviationId) => ({ userId, deviationId, pricePresetId, price })),
          // Another call can have added one in the meantime
          skipDuplicates: true,
          select: { deviationId: true },
        })
      : [];
  const added = created.map((item) => item.deviationId);
  return { added, alreadyQueued: sellableIds.filter((id) => !added.includes(id)), notSellable };
}
