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
import { Prisma, prisma } from '../db/index.js';
import { noteHelperSeen } from '../lib/helper-state.js';
import { leaseExpired, leaseHeld, SALE_MAX_ATTEMPTS } from '../lib/sale-lease.js';
import { addToSaleQueue } from '../lib/sale-queue-add.js';
import { AppError } from '../middleware/error.js';

/*
 * The browser helper that people have installed uses these routes. Their paths and formats do not
 * change; the app itself uses /sales.
 */
const router = Router();

// A request with an upload key comes from the helper
router.use((req, _res, next) => {
  if (req.headers.authorization?.startsWith('Bearer ')) {
    void noteHelperSeen(req.user!.id).catch(() => {});
  }
  next();
});

// Validation schemas
const addToQueueSchema = z.object({
  deviationIds: z.array(z.string().uuid()).min(1).max(100),
  pricePresetId: z.string().uuid(),
});

const updateStatusSchema = z.object({
  status: z.enum(['pending', 'processing', 'completed', 'failed', 'skipped']),
  errorMessage: z.string().optional(),
  errorDetails: z.any().optional(),
  screenshotKey: z.string().optional(),
});

// Today's helper sends no client id with its results
const resultSchema = z.object({ clientId: z.string().min(1).max(200).optional() });

const failSchema = resultSchema.extend({
  errorMessage: z.string(),
  errorDetails: z.any().optional(),
  screenshotKey: z.string().optional(),
});

interface Priced {
  price: number;
  currency?: string;
  pricePreset?: { currency?: string } | null;
}

/** The helper reads the currency from the saved price. A typed price has none. */
function forHelper<T extends Priced>(item: T) {
  const currency = item.currency ?? item.pricePreset?.currency ?? 'USD';
  return {
    ...item,
    pricePreset: item.pricePreset
      ? { ...item.pricePreset, currency }
      : {
          id: null,
          name: 'Typed price',
          price: item.price,
          minPrice: null,
          maxPrice: null,
          currency,
        },
  };
}

/** Only while the helper that reports still holds the job. */
const heldJob = (id: string, userId: string, clientId?: string): Prisma.SaleQueueWhereInput => ({
  id,
  userId,
  status: 'processing',
  lockedAt: leaseHeld(),
  ...(clientId && { processingBy: clientId }),
});

async function findItem(id: string, userId: string) {
  const item = await prisma.saleQueue.findFirst({ where: { id, userId } });
  if (!item) throw new AppError(404, 'Queue item not found');
  return item;
}

const notHeld = () =>
  new AppError(409, 'This job is no longer held by this browser helper. It is tried again later.');

// ============================================================================
// USER-FACING ENDPOINTS
// ============================================================================

// GET /api/sale-queue - List queue items with filters
router.get('/', async (req, res) => {
  const user = req.user!;
  const { status, page = '1', limit = '50' } = req.query;

  const pageNum = parseInt(page as string, 10);
  const limitNum = Math.min(parseInt(limit as string, 10), 100); // Cap at 100
  const offset = (pageNum - 1) * limitNum;

  const where: any = {
    userId: user.id,
  };

  if (status) {
    where.status = status as any;
  }

  const [items, total] = await Promise.all([
    prisma.saleQueue.findMany({
      where,
      include: {
        deviation: {
          select: {
            id: true,
            title: true,
            deviationUrl: true,
            publishedAt: true,
          },
        },
        pricePreset: {
          select: {
            id: true,
            name: true,
            price: true,
            minPrice: true,
            maxPrice: true,
            currency: true,
          },
        },
      },
      orderBy: { createdAt: 'asc' },
      take: limitNum,
      skip: offset,
    }),
    prisma.saleQueue.count({ where }),
  ]);

  res.json({ items: items.map(forHelper), total, page: pageNum, limit: limitNum });
});

// POST /api/sale-queue - Add deviations to sale queue
router.post('/', async (req, res) => {
  const user = req.user!;
  const { deviationIds, pricePresetId } = addToQueueSchema.parse(req.body);

  const { added, alreadyQueued, notSellable } = await addToSaleQueue(
    user.id,
    [...new Set(deviationIds)] as string[],
    pricePresetId
  );
  if (added.length + alreadyQueued.length === 0) {
    throw new AppError(400, 'No valid published deviations found');
  }
  if (notSellable.length > 0) {
    console.warn(`Some deviations not found or not published: ${notSellable.join(', ')}`);
  }
  if (added.length === 0) {
    return res.json({
      created: 0,
      skipped: alreadyQueued.length,
      message: 'All deviations already in queue',
    });
  }

  res.status(201).json({
    created: added.length,
    skipped: alreadyQueued.length,
    message: `Added ${added.length} deviation(s) to sale queue`,
  });
});

// PATCH /api/sale-queue/:id - Update queue item status (user-facing)
router.patch('/:id', async (req, res) => {
  const { id } = req.params;
  const user = req.user!;
  const data = updateStatusSchema.parse(req.body);

  await findItem(id, user.id);

  const updated = await prisma.saleQueue.update({
    where: { id },
    data: {
      status: data.status,
      errorMessage: data.errorMessage,
      errorDetails: data.errorDetails,
      screenshotKey: data.screenshotKey,
      completedAt: data.status === 'completed' ? new Date() : null,
      // A job that is processing is held from now, any other by nobody
      ...(data.status === 'processing'
        ? { lockedAt: new Date() }
        : { lockedAt: null, processingBy: null }),
    },
  });

  res.json(updated);
});

// DELETE /api/sale-queue/:id - Remove from queue
router.delete('/:id', async (req, res) => {
  const { id } = req.params;
  const user = req.user!;

  await findItem(id, user.id);

  // In one step, so that a helper cannot take it in between
  const { count } = await prisma.saleQueue.deleteMany({
    where: {
      id,
      userId: user.id,
      OR: [{ status: { not: 'processing' } }, ...leaseExpired()],
    },
  });
  if (count === 0) {
    throw new AppError(400, 'Cannot delete item currently being processed', true);
  }

  res.status(204).send();
});

// ============================================================================
// AUTOMATION CLIENT ENDPOINTS
// ============================================================================

// GET /api/sale-queue/next - Claim the next item (for the browser helper)
router.get('/next', async (req, res) => {
  const user = req.user!;
  const { clientId } = req.query;

  if (!clientId || typeof clientId !== 'string') {
    throw new AppError(400, 'clientId query parameter required');
  }

  // A job that the helper never finished, again and again, is not taken for ever
  await prisma.saleQueue.updateMany({
    where: {
      userId: user.id,
      status: 'processing',
      attempts: { gte: SALE_MAX_ATTEMPTS },
      OR: leaseExpired(),
    },
    data: {
      status: 'failed',
      errorMessage: 'The browser helper stopped before it finished',
      completedAt: new Date(),
      processingBy: null,
      lockedAt: null,
    },
  });

  // Several helpers can ask at once. The claim only counts if the job is still free.
  for (let attempt = 0; attempt < 5; attempt++) {
    const claimable: Prisma.SaleQueueWhereInput = {
      userId: user.id,
      OR: [{ status: 'pending' }, { status: 'processing', OR: leaseExpired() }],
    };
    const next = await prisma.saleQueue.findFirst({
      where: claimable,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    if (!next) break;

    const claimed = await prisma.saleQueue.updateMany({
      where: { AND: [{ id: next.id }, claimable] },
      data: {
        status: 'processing',
        processingBy: clientId,
        lockedAt: new Date(),
        lastAttemptAt: new Date(),
        attempts: { increment: 1 },
      },
    });
    if (claimed.count === 0) continue;

    const item = await prisma.saleQueue.findUnique({
      where: { id: next.id },
      include: { deviation: true, pricePreset: true },
    });
    return res.json({ item: item && forHelper(item) });
  }

  res.json({ item: null, message: 'Queue empty' });
});

// POST /api/sale-queue/:id/heartbeat - Keep holding a slow job
router.post('/:id/heartbeat', async (req, res) => {
  const { id } = req.params;
  const user = req.user!;
  const { clientId } = resultSchema.parse(req.body ?? {});

  const { count } = await prisma.saleQueue.updateMany({
    where: heldJob(id, user.id, clientId),
    data: { lockedAt: new Date() },
  });
  if (count === 0) {
    await findItem(id, user.id);
    throw notHeld();
  }

  res.json({ ok: true });
});

// POST /api/sale-queue/:id/complete - Mark item as completed
router.post('/:id/complete', async (req, res) => {
  const { id } = req.params;
  const user = req.user!;
  const { clientId } = resultSchema.parse(req.body ?? {});

  const { count } = await prisma.saleQueue.updateMany({
    where: heldJob(id, user.id, clientId),
    data: {
      status: 'completed',
      completedAt: new Date(),
      processingBy: null,
      lockedAt: null,
      errorMessage: null, // Clear any previous errors
      errorDetails: Prisma.DbNull,
    },
  });
  const item = await findItem(id, user.id);
  // The same report again, after its answer was lost, is fine
  if (count === 0 && item.status !== 'completed') throw notHeld();

  res.json(item);
});

// POST /api/sale-queue/:id/fail - Mark item as failed
router.post('/:id/fail', async (req, res) => {
  const { id } = req.params;
  const user = req.user!;
  const { clientId, errorMessage, errorDetails, screenshotKey } = failSchema.parse(req.body);

  const item = await findItem(id, user.id);

  // Retry logic: max 3 attempts, then mark as failed
  const shouldRetry = item.attempts < SALE_MAX_ATTEMPTS;

  const { count } = await prisma.saleQueue.updateMany({
    where: heldJob(id, user.id, clientId),
    data: {
      status: shouldRetry ? 'pending' : 'failed',
      errorMessage,
      errorDetails,
      screenshotKey,
      processingBy: null,
      lockedAt: null,
      // If final failure, set completedAt
      ...(shouldRetry ? {} : { completedAt: new Date() }),
    },
  });
  if (count === 0) throw notHeld();

  res.json({ item: await findItem(id, user.id), willRetry: shouldRetry });
});

// POST /api/sale-queue/cleanup - Unlock stale jobs (admin/manual cleanup)
router.post('/cleanup', async (req, res) => {
  const user = req.user!;

  // Find all stuck jobs in 'processing' status (manual cleanup, no time limit)
  const staleItems = await prisma.saleQueue.findMany({
    where: {
      userId: user.id,
      status: 'processing',
    },
  });

  // Reset them to pending
  await prisma.saleQueue.updateMany({
    where: {
      id: { in: staleItems.map((item) => item.id) },
    },
    data: {
      status: 'pending',
      processingBy: null,
      lockedAt: null,
    },
  });

  res.json({
    cleaned: staleItems.length,
    message: `Unlocked ${staleItems.length} stuck jobs`,
  });
});

export { router as saleQueueRouter };
