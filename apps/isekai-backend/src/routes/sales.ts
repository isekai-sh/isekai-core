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

import { Router } from 'express';
import { z } from 'zod';
import {
  MAX_BATCH,
  MAX_PAGE_SIZE,
  PAGE_SIZE,
  SALE_STATES,
  type RetriedSales,
  type SaleRow,
  type SalesList,
  type SaleState,
  type SellResult,
} from '@isekai/shared/api';
import { prisma } from '../db/index.js';
import type { Prisma } from '../db/index.js';
import { getHelperState } from '../lib/helper-state.js';
import { postRowsByIds } from '../lib/post-row.js';
import { leaseExpired, SALE_MAX_ATTEMPTS } from '../lib/sale-lease.js';
import { addToSaleQueue } from '../lib/sale-queue-add.js';
import { AppError } from '../middleware/error.js';

/** The contract is in packages/shared/src/api/sales.ts. */
const router = Router();

type Status = 'pending' | 'processing' | 'completed' | 'failed';

const STATE_OF: Record<Status, SaleState> = {
  pending: 'waiting',
  processing: 'listing',
  completed: 'listed',
  failed: 'failed',
};
/** What is being listed is still waiting for the artist, so that list holds both. */
const STATUSES_OF: Record<SaleState, Status[]> = {
  waiting: ['pending', 'processing'],
  listing: ['processing'],
  listed: ['completed'],
  failed: ['failed'],
};

const priceCents = z
  .number()
  .int()
  .min(100, 'Enter a price of at least $1')
  .max(1_000_000, 'Enter a price of at most $10,000');

const listSchema = z.object({
  state: z.enum(SALE_STATES).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(PAGE_SIZE),
});

const sellSchema = z
  .object({
    postIds: z.array(z.string().uuid()).min(1).max(MAX_BATCH),
    priceCents: priceCents.optional(),
    savedPriceId: z.string().uuid().optional(),
    saveAs: z.string().trim().min(1).max(100).optional(),
  })
  .refine((data) => (data.priceCents === undefined) !== (data.savedPriceId === undefined), {
    message: 'Enter a price or choose a saved one',
    path: ['priceCents'],
  });

// The place of the last row, so that none is skipped when rows change their state
const writeCursor = (row: { createdAt: Date; id: string }) =>
  Buffer.from(`${row.createdAt.toISOString()}|${row.id}`).toString('base64url');

function readCursor(cursor: string) {
  const [time, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const createdAt = new Date(time);
  if (!id || Number.isNaN(createdAt.getTime())) {
    throw new AppError(400, 'This list has changed. Reload the page.');
  }
  return { createdAt, id };
}

interface SaleRecord {
  id: string;
  deviationId: string;
  status: string;
  price: number;
  currency: string;
  attempts: number;
  errorMessage: string | null;
  lockedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

function problemOf({ status, errorMessage, attempts }: SaleRecord): string | null {
  if (!errorMessage || status === 'completed' || status === 'processing') return null;
  const tries = attempts === 1 ? 'once' : `${attempts} times`;
  const reason = errorMessage.replace(/[.\s]+$/, '');
  if (status === 'failed') return attempts > 1 ? `${reason}. Tried ${tries}.` : reason;
  return attempts > 0 && attempts < SALE_MAX_ATTEMPTS
    ? `${reason}. Tried ${tries}, it is tried again.`
    : reason;
}

async function saleRows(userId: string, records: SaleRecord[]): Promise<SaleRow[]> {
  const posts = await postRowsByIds(
    userId,
    records.map((record) => record.deviationId)
  );
  const byId = new Map(posts.map((post) => [post.id, post]));
  return records.flatMap((record) => {
    const post = byId.get(record.deviationId);
    const state = STATE_OF[record.status as Status];
    if (!post || !state) return [];
    const at =
      state === 'waiting'
        ? record.createdAt
        : state === 'listing'
          ? (record.lockedAt ?? record.updatedAt)
          : (record.completedAt ?? record.updatedAt);
    return [
      {
        id: record.id,
        post,
        priceCents: record.price,
        currency: record.currency,
        state,
        problem: problemOf(record),
        at: at.toISOString(),
      },
    ];
  });
}

async function saleRow(userId: string, id: string): Promise<SaleRow> {
  const record = await prisma.saleQueue.findFirst({ where: { id, userId } });
  const [row] = record ? await saleRows(userId, [record]) : [];
  if (!row) throw new AppError(404, 'This sale was not found. It may have been removed.');
  return row;
}

/** Changes a sale that is still in one of these states. Says why it cannot, if it cannot. */
async function change(
  userId: string,
  id: string,
  from: Status[],
  data: Prisma.SaleQueueUncheckedUpdateManyInput
): Promise<SaleRow> {
  const { count } = await prisma.saleQueue.updateMany({
    where: { id, userId, status: { in: from } },
    data,
  });
  const row = await saleRow(userId, id);
  if (count === 0) {
    throw new AppError(
      409,
      row.state === 'listing'
        ? 'It is being listed right now.'
        : row.state === 'listed'
          ? 'It is already listed.'
          : 'It has changed. Look at it again.'
    );
  }
  return row;
}

/** Everything a failed sale needs to be taken up again */
const AGAIN = {
  status: 'pending',
  attempts: 0,
  errorMessage: null,
  completedAt: null,
  lockedAt: null,
  processingBy: null,
} as const;

router.get('/', async (req, res) => {
  const userId = req.user!.id;
  const { state, cursor, limit } = listSchema.parse(req.query);
  const statuses = state ? STATUSES_OF[state] : (Object.keys(STATE_OF) as Status[]);
  // Waiting ones in the order the helper takes them, the others newest first
  const order = state === 'waiting' || state === 'listing' ? 'asc' : 'desc';
  const beyond = order === 'asc' ? 'gt' : 'lt';
  const after = cursor ? readCursor(cursor) : null;

  const [records, counts, helper] = await Promise.all([
    prisma.saleQueue.findMany({
      where: {
        userId,
        status: { in: statuses },
        ...(after && {
          OR: [
            { createdAt: { [beyond]: after.createdAt } },
            { createdAt: after.createdAt, id: { [beyond]: after.id } },
          ],
        }),
      },
      orderBy: [{ createdAt: order }, { id: order }],
      take: limit + 1,
    }),
    prisma.saleQueue.groupBy({ by: ['status'], where: { userId }, _count: { _all: true } }),
    getHelperState(userId),
  ]);

  const totals: SalesList['totals'] = { waiting: 0, listing: 0, listed: 0, failed: 0 };
  for (const { status, _count } of counts) {
    const of = STATE_OF[status as Status];
    if (of) totals[of] = _count._all;
  }
  const page = records.slice(0, limit);
  const answer: SalesList = {
    items: await saleRows(userId, page),
    next: records.length > limit ? writeCursor(page[page.length - 1]) : null,
    totals,
    helper,
  };
  res.json(answer);
});

router.post('/', async (req, res) => {
  const userId = req.user!.id;
  const input = sellSchema.parse(req.body);
  const postIds = [...new Set(input.postIds)];

  let price: Parameters<typeof addToSaleQueue>[2] = input.savedPriceId!;
  if (input.priceCents !== undefined) {
    price = { priceCents: input.priceCents };
  }
  const { added, alreadyQueued, notSellable } = await addToSaleQueue(userId, postIds, price);

  // Saved once the sale is taken, and only once for the same name
  if (input.saveAs && input.priceCents !== undefined) {
    const same = { userId, name: input.saveAs, price: input.priceCents, archivedAt: null };
    if (!(await prisma.pricePreset.findFirst({ where: same }))) {
      await prisma.pricePreset.create({
        data: { userId, name: input.saveAs, price: input.priceCents },
      });
    }
  }

  const own = notSellable.length
    ? await prisma.deviation.findMany({
        where: { id: { in: notSellable }, userId },
        select: { id: true, status: true },
      })
    : [];
  const statusOf = new Map(own.map((post) => [post.id, post.status]));
  const answer: SellResult = {
    added: added.length,
    skipped: [
      ...alreadyQueued.map((id) => ({ id, reason: 'Already in Sales' })),
      ...notSellable.map((id) => ({
        id,
        reason: !statusOf.has(id)
          ? 'This post was not found'
          : statusOf.get(id) === 'published'
            ? 'It has no link to DeviantArt'
            : 'It is not published',
      })),
    ],
  };
  res.json(answer);
});

router.post('/retry-failed', async (req, res) => {
  const { count } = await prisma.saleQueue.updateMany({
    where: { userId: req.user!.id, status: 'failed' },
    data: AGAIN,
  });
  const answer: RetriedSales = { retried: count };
  res.json(answer);
});

router.patch('/:id', async (req, res) => {
  const body = z.object({ priceCents }).parse(req.body);
  // A typed price no longer belongs to a saved one
  res.json(
    await change(req.user!.id, req.params.id, ['pending', 'failed'], {
      price: body.priceCents,
      pricePresetId: null,
    })
  );
});

router.post('/:id/retry', async (req, res) => {
  res.json(await change(req.user!.id, req.params.id, ['failed'], AGAIN));
});

router.delete('/:id', async (req, res) => {
  const where = { id: req.params.id, userId: req.user!.id };
  const { count } = await prisma.saleQueue.deleteMany({
    where: { ...where, OR: [{ status: { not: 'processing' } }, ...leaseExpired()] },
  });
  if (count === 0 && (await prisma.saleQueue.findFirst({ where }))) {
    throw new AppError(409, 'It is being listed right now. Try again in a few minutes.');
  }
  res.status(204).send();
});

export { router as salesRouter };
