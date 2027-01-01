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
 * What is left of the old routes of a post: the two answers about one that may already be live, and
 * the order of its files. Everything else is in posts.ts.
 */
import { Router } from 'express';
import { z } from 'zod';
import { filesInOrder } from '@isekai/shared';
import { prisma } from '../db/index.js';
import type { DeviationWithFiles } from '../lib/deviation-actions.js';
import { withFiles } from '../lib/deviation-actions.js';
import { lockPostForEdit } from '../lib/deviation-files.js';
import { confirmLive, publishAgain } from '../lib/live-answers.js';
import { assertNotPaused } from '../lib/pause.js';
import { postNotFound } from '../lib/post-row.js';
import { syncStashItem } from '../lib/stash-copy.js';
import { AppError } from '../middleware/error.js';
import { limitPosts } from '../middleware/rate-limit.js';

const router = Router();

async function findOwnPost(id: string, userId: string): Promise<DeviationWithFiles> {
  const post = await prisma.deviation.findFirst({ where: { id, userId }, include: withFiles });
  if (!post) throw postNotFound();
  return post;
}

const fileIdSchema = z.string().min(1).optional();
const confirmLiveSchema = z.object({ url: z.string().min(1).max(500), fileId: fileIdSchema });
const publishAgainSchema = z.object({ fileId: fileIdSchema });

// "It is live": the artist found a post that may already be live, and gives its link
router.post('/:id/confirm-live', async (req, res) => {
  const { url, fileId } = confirmLiveSchema.parse(req.body);
  const post = await findOwnPost(req.params.id, req.user!.id);
  res.json(await confirmLive(post, url, fileId));
});

// "Publish again": the artist checked that a post that may already be live is not
router.post('/:id/publish-again', async (req, res) => {
  const { fileId } = publishAgainSchema.parse(req.body ?? {});
  const post = await findOwnPost(req.params.id, req.user!.id);
  // Before the answer is saved, or it would be gone without anything being published
  await assertNotPaused(post.userId);
  await limitPosts(post.userId);
  res.json(await publishAgain(post, fileId));
});

const fileOrderSchema = z.array(z.string()).refine((ids) => new Set(ids).size === ids.length);

// Reorder the files of a post. Files that are left out follow in their present order.
router.patch('/:id/files/reorder', async (req, res) => {
  const { id } = req.params;
  const parsed = fileOrderSchema.safeParse(req.body.fileIds);
  if (!parsed.success) {
    throw new AppError(400, 'fileIds must be an array of different file ids');
  }
  const fileIds = parsed.data;

  await prisma.$transaction(async (tx) => {
    const post = await lockPostForEdit(tx, id, req.user!.id);
    const byId = new Map(filesInOrder(post.files).map((file) => [file.id, file]));
    if (fileIds.some((fileId) => !byId.has(fileId))) {
      throw new AppError(400, 'fileIds has a file that does not belong to this post');
    }

    const order = new Set([...fileIds, ...byId.keys()]);
    for (const [sortOrder, fileId] of [...order].entries()) {
      if (byId.get(fileId)!.sortOrder === sortOrder) continue;
      await tx.deviationFile.update({ where: { id: fileId }, data: { sortOrder } });
    }
    await syncStashItem(tx, id);
  });

  res.json({ success: true });
});

export { router as deviationsRouter };
