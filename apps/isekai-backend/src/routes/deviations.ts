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
import { prisma } from '../db/index.js';
import { AppError } from '../middleware/error.js';
import { cancelScheduledDeviation } from '../queues/deviation-publisher.js';
import { scheduleRateLimit, batchRateLimit } from '../middleware/rate-limit.js';
import type { DeviationStatus, MatureLevel, UploadMode } from '../db/index.js';
import { deleteStoredDeviationFiles } from '../lib/deviation-files.js';
import { curationScopeFilter } from '../lib/curation-status.js';
import {
  batchOutcome,
  cancelPost,
  loadBatch,
  parseScheduleDate,
  publishPostNow,
  reschedulePost,
  runBatch,
  schedulePost,
  serializeDeviation,
  withFiles,
} from '../lib/deviation-actions.js';
import type { DeviationWithFiles } from '../lib/deviation-actions.js';
import { confirmLive, publishAgain } from '../lib/live-answers.js';
import {
  assertNotInBrowser,
  changesStashCopy,
  markStashOutdated,
  syncStashItem,
} from '../lib/stash-copy.js';

const router = Router();

async function findOwnDeviation(id: string, userId: string): Promise<DeviationWithFiles> {
  const deviation = await prisma.deviation.findFirst({
    where: { id, userId },
    include: withFiles,
  });
  if (!deviation) {
    throw new AppError(404, 'Deviation not found');
  }
  return deviation;
}

const createDeviationSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().optional(),
  tags: z.array(z.string()).optional(),
  categoryPath: z.string().optional(),
  galleryIds: z.array(z.string()).optional(),
  isMature: z.boolean().optional(),
  matureLevel: z.enum(['moderate', 'strict']).optional(),
  allowComments: z.boolean().optional(),
  allowFreeDownload: z.boolean().optional(),
  isAiGenerated: z.boolean().optional(),
  noAi: z.boolean().optional(),
  uploadMode: z.enum(['single', 'multiple']).optional(),
  scheduledAt: z.string().optional(),
});

// List deviations
router.get('/', async (req, res) => {
  const { status, page = '1', limit = '20', curation = 'all' } = req.query;
  const userId = req.user!.id;
  const curationScope = z.enum(['uncurated', 'curated', 'all']).parse(curation);

  const pageNum = parseInt(page as string, 10);
  const limitNum = parseInt(limit as string, 10);
  const offset = (pageNum - 1) * limitNum;

  const whereClause = {
    userId,
    ...(status && typeof status === 'string' ? { status: status as DeviationStatus } : {}),
    ...curationScopeFilter(curationScope),
  };

  const [userDeviations, total] = await Promise.all([
    prisma.deviation.findMany({
      where: whereClause,
      orderBy: { createdAt: 'desc' },
      take: limitNum,
      skip: offset,
      include: {
        files: { include: { variants: true } },
      },
    }),
    prisma.deviation.count({
      where: whereClause,
    }),
  ]);

  // Transform to match frontend types
  const transformedDeviations = userDeviations.map((deviation) =>
    serializeDeviation(deviation, deviation.files)
  );

  res.json({ deviations: transformedDeviations, total });
});

// Get single deviation
router.get('/:id', async (req, res) => {
  const { id } = req.params;
  const userId = req.user!.id;

  const deviation = await prisma.deviation.findFirst({
    where: { id, userId },
    include: { files: { include: { variants: true } } },
  });

  if (!deviation) {
    throw new AppError(404, 'Deviation not found');
  }

  res.json(serializeDeviation(deviation, deviation.files));
});

// Create deviation
router.post('/', async (req, res) => {
  const user = req.user!;

  // Note: No draft limit check - only scheduled deviations are limited
  const data = createDeviationSchema.parse(req.body);

  const deviation = await prisma.deviation.create({
    data: {
      userId: user.id,
      ingestSource: 'manual',
      curationStatus: 'curated',
      curatedAt: new Date(),
      title: data.title,
      description: data.description,
      tags: data.tags ?? [],
      categoryPath: data.categoryPath,
      galleryIds: data.galleryIds ?? [],
      isMature: data.isMature ?? false,
      matureLevel: data.matureLevel as MatureLevel | undefined,
      allowComments: data.allowComments ?? true,
      allowFreeDownload: data.allowFreeDownload ?? false,
      isAiGenerated: data.isAiGenerated ?? false,
      noAi: data.noAi ?? false,
      uploadMode: (data.uploadMode ?? 'single') as UploadMode,
    },
  });

  res.status(201).json({
    ...deviation,
    files: [],
    scheduledAt: null,
    actualPublishAt: null,
    publishedAt: null,
    lastRetryAt: null,
    createdAt: deviation.createdAt.toISOString(),
    updatedAt: deviation.updatedAt.toISOString(),
  });
});

// Update deviation
router.patch('/:id', async (req, res) => {
  const { id } = req.params;
  const userId = req.user!.id;

  const deviation = await prisma.deviation.findFirst({
    where: { id, userId },
  });

  if (!deviation) {
    throw new AppError(404, 'Deviation not found');
  }

  if (deviation.status === 'published') {
    throw new AppError(400, 'Cannot edit published deviation');
  }

  const data = createDeviationSchema.partial().parse(req.body);

  // Only the date would change here, not the publish job, so the post would still go
  // out at the old time. On any other post, a date blocks it from being scheduled.
  if (data.scheduledAt !== undefined) {
    throw new AppError(
      400,
      deviation.status === 'scheduled'
        ? 'The date of a scheduled post cannot be changed here. Reschedule it instead.'
        : 'This post is not scheduled, so its date cannot be changed here. Schedule it with the date instead.'
    );
  }

  // The publisher works with the version it has read, so this edit would be lost
  if (deviation.executionLockId) {
    throw new AppError(409, 'This post is being published right now. Try again in a few minutes.');
  }

  const isStashCopyOutdated = changesStashCopy(deviation, data);
  if (isStashCopyOutdated) await assertNotInBrowser(id);

  const updated = await prisma.$transaction(async (tx) => {
    const edited = await tx.deviation.updateMany({
      where: { id, status: deviation.status, executionLockId: null },
      data: { ...data, updatedAt: new Date() },
    });
    if (edited.count === 0) {
      throw new AppError(409, 'This post changed or started publishing. Refresh and try again.');
    }
    if (isStashCopyOutdated) await markStashOutdated(tx, id);
    return tx.deviation.findUniqueOrThrow({ where: { id } });
  });

  res.json({
    ...updated,
    scheduledAt: updated.scheduledAt?.toISOString() ?? null,
    actualPublishAt: updated.actualPublishAt?.toISOString() ?? null,
    publishedAt: updated.publishedAt?.toISOString() ?? null,
    lastRetryAt: updated.lastRetryAt?.toISOString() ?? null,
    createdAt: updated.createdAt.toISOString(),
    updatedAt: updated.updatedAt.toISOString(),
  });
});

// Delete deviation
router.delete('/:id', async (req, res) => {
  const { id } = req.params;
  const userId = req.user!.id;

  const deviation = await prisma.deviation.findFirst({
    where: { id, userId },
    include: { files: { include: { variants: true } } },
  });

  if (!deviation) {
    throw new AppError(404, 'Deviation not found');
  }

  // Delete files from storage
  if (deviation.files && deviation.files.length > 0) {
    await deleteStoredDeviationFiles(deviation.files);
  }

  // Cancel scheduled job if deviation is scheduled
  if (deviation.status === 'scheduled') {
    await cancelScheduledDeviation(id);
  }

  await prisma.deviation.delete({ where: { id } });

  res.status(204).send();
});

// Schedule deviation
router.post('/:id/schedule', scheduleRateLimit, async (req, res) => {
  const scheduledDate = parseScheduleDate(req.body.scheduledAt);
  const deviation = await findOwnDeviation(req.params.id, req.user!.id);
  res.json(await schedulePost(deviation, scheduledDate));
});

// Publish now
router.post('/:id/publish-now', scheduleRateLimit, async (req, res) => {
  const deviation = await findOwnDeviation(req.params.id, req.user!.id);
  res.json(await publishPostNow(deviation));
});

// Move a scheduled deviation to another date
router.post('/:id/reschedule', scheduleRateLimit, async (req, res) => {
  const scheduledDate = parseScheduleDate(req.body.scheduledAt);
  const deviation = await findOwnDeviation(req.params.id, req.user!.id);
  res.json(await reschedulePost(deviation, scheduledDate));
});

// Cancel scheduled deviation
router.post('/:id/cancel', async (req, res) => {
  const deviation = await findOwnDeviation(req.params.id, req.user!.id);
  res.json(await cancelPost(deviation));
});

const fileIdSchema = z.string().min(1).optional();
const confirmLiveSchema = z.object({ url: z.string().min(1).max(500), fileId: fileIdSchema });
const publishAgainSchema = z.object({ fileId: fileIdSchema });

// "It is live": the artist found a post that may already be live, and gives its link
router.post('/:id/confirm-live', scheduleRateLimit, async (req, res) => {
  const { url, fileId } = confirmLiveSchema.parse(req.body);
  const deviation = await findOwnDeviation(req.params.id, req.user!.id);
  res.json(await confirmLive(deviation, url, fileId));
});

// "Publish again": the artist checked that a post that may already be live is not
router.post('/:id/publish-again', scheduleRateLimit, async (req, res) => {
  const { fileId } = publishAgainSchema.parse(req.body ?? {});
  const deviation = await findOwnDeviation(req.params.id, req.user!.id);
  res.json(await publishAgain(deviation, fileId));
});

// Reorder deviation files
router.patch('/:id/files/reorder', async (req, res) => {
  const { id } = req.params;
  const userId = req.user!.id;
  const { fileIds } = req.body;

  if (!Array.isArray(fileIds)) {
    throw new AppError(400, 'fileIds must be an array');
  }

  const deviation = await prisma.deviation.findFirst({
    where: { id, userId },
  });

  if (!deviation) {
    throw new AppError(404, 'Deviation not found');
  }

  // Update sort order for each file
  for (let i = 0; i < fileIds.length; i++) {
    await prisma.deviationFile.update({
      where: { id: fileIds[i] },
      data: { sortOrder: i },
    });
  }
  await syncStashItem(id);

  res.json({ success: true });
});

// Every batch route answers 200 with what succeeded, plus `errors` (id and reason) and
// `summary` for what was refused.

// Batch delete deviations
router.post('/batch-delete', batchRateLimit, async (req, res) => {
  const user = req.user!;
  const { total, deviations, errors } = await loadBatch(req.body.deviationIds, user.id);

  const drafts = deviations.filter((deviation) => deviation.status === 'draft');
  for (const deviation of deviations) {
    if (deviation.status !== 'draft') {
      errors.push({ id: deviation.id, error: 'Only draft deviations can be deleted' });
    }
  }

  if (drafts.length > 0) {
    // Delete files from storage
    await deleteStoredDeviationFiles(drafts.flatMap((draft) => draft.files));

    // Delete from DB (cascade removes files)
    await prisma.deviation.deleteMany({
      where: { id: { in: drafts.map((draft) => draft.id) }, userId: user.id },
    });
  }

  res.json({ success: true, deletedCount: drafts.length, ...batchOutcome(total, errors) });
});

// Batch reschedule deviations
router.post('/batch-reschedule', batchRateLimit, async (req, res) => {
  const scheduledDate = parseScheduleDate(req.body.scheduledAt);
  res.json(
    await runBatch(req.body.deviationIds, req.user!.id, (deviation) =>
      reschedulePost(deviation, scheduledDate)
    )
  );
});

// Batch cancel scheduled deviations
router.post('/batch-cancel', batchRateLimit, async (req, res) => {
  res.json(await runBatch(req.body.deviationIds, req.user!.id, cancelPost));
});

// Batch schedule deviations
router.post('/batch-schedule', batchRateLimit, async (req, res) => {
  const scheduledDate = parseScheduleDate(req.body.scheduledAt);
  res.json(
    await runBatch(req.body.deviationIds, req.user!.id, (deviation) =>
      schedulePost(deviation, scheduledDate)
    )
  );
});

// Batch publish now
router.post('/batch-publish-now', batchRateLimit, async (req, res) => {
  res.json(await runBatch(req.body.deviationIds, req.user!.id, publishPostNow));
});

export { router as deviationsRouter };
