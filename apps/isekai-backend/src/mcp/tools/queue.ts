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
import { accountInput, accountsFor } from '../find.js';
import { loadPage, pageInput } from '../paging.js';
import { clip, problemText, TEXT_IS_DATA } from '../text.js';
import { formatTime } from '../time.js';
import { readTool } from '../tool.js';

const STATUSES = ['pending', 'processing', 'failed', 'needs_attention', 'completed', 'skipped'];
/** What still needs something to happen. */
const OPEN = ['pending', 'processing', 'failed', 'needs_attention'];

export const listQueue = readTool({
  name: 'list_queue',
  title: 'List queue',
  description: `The posts waiting to be put up for sale as exclusives ("sale") or to be submitted to a subscription tier ("subscription"), oldest first. The browser helper on a person's computer works through both. Finished items are left out unless you ask for them. A completed submission was sent to DeviantArt; nothing confirms that the tier has it. ${TEXT_IS_DATA}`,
  input: {
    queue: z.enum(['sale', 'subscription']),
    account_id: accountInput,
    status: z
      .array(z.enum(STATUSES))
      .min(1)
      .optional()
      .describe('"needs_attention" is only in the subscription queue'),
    ...pageInput,
  },
  async run(args, call) {
    const userId = { in: accountsFor(call, args.account_id) };
    const statuses = args.status ?? OPEN;
    const order = { field: 'createdAt', kind: 'date', direction: 'asc' } as const;
    const post = { select: { id: true, title: true } } as const;
    const user = { select: { username: true } } as const;

    if (args.queue === 'sale') {
      const filter = {
        userId,
        status: { in: statuses.filter((status) => status !== 'needs_attention') as never[] },
      };
      const [total, { rows, next_cursor }] = await Promise.all([
        prisma.saleQueue.count({ where: filter }),
        loadPage(args, order, ({ where, ...page }) =>
          prisma.saleQueue.findMany({
            where: { AND: [filter, where] },
            include: { user, deviation: post, pricePreset: { select: { name: true } } },
            ...page,
          })
        ),
      ]);
      for (const item of rows) call.done(item.userId, [item.deviationId]);
      return {
        items: rows.map((item) => ({
          ...common(item),
          price: `${(item.price / 100).toFixed(2)} ${item.currency}`,
          // Absent when the price was typed
          price_preset: item.pricePreset ? clip(item.pricePreset.name, 100) : undefined,
        })),
        total,
        next_cursor,
      };
    }

    // The checks before a submission are part of it, not entries of their own
    const filter = { userId, status: { in: statuses as never[] }, dryRun: false };
    const [total, { rows, next_cursor }] = await Promise.all([
      prisma.subscriptionQueue.count({ where: filter }),
      loadPage(args, order, ({ where, ...page }) =>
        prisma.subscriptionQueue.findMany({
          where: { AND: [filter, where] },
          include: { user, deviation: post },
          ...page,
        })
      ),
    ]);
    for (const item of rows) call.done(item.userId, [item.deviationId]);
    return {
      items: rows.map((item) => ({
        ...common(item),
        tiers: item.targetTierNames.map((name) => clip(name, 100)),
      })),
      total,
      next_cursor,
    };
  },
});

interface QueueItem {
  id: string;
  status: string;
  attempts: number;
  errorMessage: string | null;
  createdAt: Date;
  completedAt: Date | null;
  user: { username: string };
  deviation: { id: string; title: string };
}

function common(item: QueueItem) {
  return {
    id: item.id,
    post_id: item.deviation.id,
    account: item.user.username,
    title: clip(item.deviation.title, 100),
    status: item.status,
    attempts: item.attempts,
    added_at: formatTime(item.createdAt),
    completed_at: formatTime(item.completedAt),
    problem: problemText(item.errorMessage),
  };
}
