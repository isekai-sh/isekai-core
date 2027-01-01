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

import { randomUUID } from 'node:crypto';
import { mayBeLive, NO_FILE_MAY_BE_LIVE } from '@isekai/shared';
import { prisma } from '../db/index.js';
import { AppError } from '../middleware/error.js';
import type { DeviationWithFiles } from './deviation-actions.js';
import { deleteStoredDeviationFiles } from './deviation-files.js';

/**
 * If a post that may be live turns out not to be, Core has the only original. So it is
 * deleted only when the artist was warned about that post.
 */
export function assertMayLoseOriginal(deviation: DeviationWithFiles, isWarned: boolean) {
  if (mayBeLive(deviation.files) && !isWarned) {
    throw new AppError(
      409,
      'This post may already be live on DeviantArt. Check it first: deleting it also deletes the original image.'
    );
  }
}

/**
 * Delete a draft or failed post with its images. It takes the execution lock first, so the
 * post cannot be scheduled, published or answered while its images are being removed.
 */
export async function deleteRestingPost(
  deviation: DeviationWithFiles,
  { isWarned = false }: { isWarned?: boolean } = {}
): Promise<void> {
  if (deviation.status !== 'draft' && deviation.status !== 'failed') {
    throw new AppError(400, 'Only drafts and failed posts can be deleted here');
  }
  assertMayLoseOriginal(deviation, isWarned);

  const lockId = `delete-${randomUUID()}`;
  const locked = await prisma.deviation.updateMany({
    where: {
      id: deviation.id,
      userId: deviation.userId,
      status: deviation.status,
      executionLockId: null,
      ...(isWarned ? {} : NO_FILE_MAY_BE_LIVE),
    },
    data: { executionLockId: lockId, executionLockedAt: new Date() },
  });
  if (locked.count === 0) {
    throw new AppError(409, 'This post changed or started publishing. Refresh and try again.');
  }

  try {
    await deleteStoredDeviationFiles(deviation.files);
  } catch (error) {
    console.error(`[Delete] Could not delete the images of deviation ${deviation.id}:`, error);
    await prisma.deviation.updateMany({
      where: { id: deviation.id, executionLockId: lockId },
      data: { executionLockId: null, executionLockedAt: null },
    });
    throw new AppError(
      500,
      'Not all images could be deleted, so the post was kept. Delete it again.'
    );
  }
  // Cascade removes the files
  await prisma.deviation.deleteMany({ where: { id: deviation.id, executionLockId: lockId } });
}
