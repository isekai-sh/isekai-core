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

import { z } from 'zod4';
import { prisma } from '../../db/index.js';
import { addToSaleQueue } from '../../lib/sale-queue-add.js';
import { AppError } from '../../middleware/error.js';
import { forEachPost, postIdsInput, wrongStatus } from '../batch.js';
import { idInput } from '../text.js';
import { writeTool } from '../tool.js';

export const queueSales = writeTool({
  name: 'queue_sales',
  title: 'Queue exclusive sales',
  description:
    "Put published posts up for sale as exclusives with a price preset of the same account. The browser helper on a person's computer does the rest. Posts already in the queue keep their price.",
  permission: 'schedule',
  destructive: true,
  idempotent: true,
  input: {
    post_ids: postIdsInput,
    price_preset_id: idInput.describe('From list_presets with kind "price"'),
  },
  async run({ post_ids, price_preset_id }, call) {
    const preset = await prisma.pricePreset.findFirst({
      where: {
        id: price_preset_id,
        userId: { in: call.agent.accountIds },
        archivedAt: null,
      },
    });
    if (!preset) throw new AppError(404, 'Price preset not found in the accounts of this key.');
    const own = await prisma.deviation.findMany({
      where: { id: { in: post_ids }, userId: preset.userId },
      select: { id: true },
    });
    const { added, alreadyQueued } = await addToSaleQueue(
      preset.userId,
      own.map((post) => post.id),
      preset.id
    );

    return forEachPost(call, 'queue_sales', post_ids, async (post) => {
      if (added.includes(post.id)) return { queued: true };
      if (alreadyQueued.includes(post.id)) return { queued: true, was_queued_before: true };
      if (post.userId !== preset.userId) {
        throw new AppError(400, 'This post and the price preset belong to different accounts.');
      }
      throw wrongStatus(post, 'a published post with a link');
    });
  },
});
