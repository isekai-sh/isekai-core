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

import {
  isBeingPublished,
  mayBeLive,
  NO_FILE_MAY_BE_LIVE,
  notBeingPublished,
} from '@isekai/shared';
import { deletePosts } from '@isekai/shared/storage';
import { prisma } from '../db/index.js';
import { AppError } from '../middleware/error.js';
import { cancelScheduledDeviation } from '../queues/deviation-publisher.js';
import { afterCommit } from './after-commit.js';
import type { DeviationWithFiles } from './deviation-actions.js';

/**
 * Delete a post with its files. The images are deleted by the publisher afterwards, so if
 * anything fails here, the post still has all of them.
 *
 * If a post that may be live turns out not to be, Core has the only original. So it is
 * deleted only when the artist was warned about that post (`isWarned`).
 */
export async function deletePost(
  deviation: DeviationWithFiles,
  { isWarned = false }: { isWarned?: boolean } = {}
): Promise<void> {
  if (mayBeLive(deviation.files) && !isWarned) {
    throw new AppError(
      409,
      'This post may already be live on DeviantArt. Check it first: deleting it also deletes the original image.'
    );
  }
  if (isBeingPublished(deviation)) {
    throw new AppError(
      409,
      'This post is being published right now, so it cannot be deleted. Try again in a few minutes.'
    );
  }

  const deleted = await prisma.$transaction((tx) =>
    deletePosts(tx, {
      id: deviation.id,
      userId: deviation.userId,
      status: deviation.status,
      ...notBeingPublished(),
      ...(isWarned ? {} : NO_FILE_MAY_BE_LIVE),
    })
  );
  if (deleted.postIds.length === 0) {
    throw new AppError(409, 'This post changed or started publishing. Refresh and try again.');
  }

  // Last, because the post would lose its job if it could not be deleted. A job that stays
  // behind does nothing: the publisher skips a post that is gone.
  if (['scheduled', 'publishing', 'uploading'].includes(deviation.status)) {
    await afterCommit('cancel the job of a deleted post', () =>
      cancelScheduledDeviation(deviation.id)
    );
  }
}

/** Delete for a batch, where nobody was warned about single posts. */
export async function deleteRestingPost(deviation: DeviationWithFiles): Promise<void> {
  if (deviation.status !== 'draft' && deviation.status !== 'failed') {
    throw new AppError(400, 'Only drafts and failed posts can be deleted here');
  }
  await deletePost(deviation);
}
