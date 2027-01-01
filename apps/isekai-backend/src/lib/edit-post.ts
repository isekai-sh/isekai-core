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
import type { Deviation, Prisma } from '../db/index.js';
import { AppError } from '../middleware/error.js';
import { assertNotInBrowser, changesStashCopy, markStashOutdated } from './stash-copy.js';

export type PostChanges = Partial<
  Pick<
    Deviation,
    | 'title'
    | 'description'
    | 'tags'
    | 'categoryPath'
    | 'galleryIds'
    | 'isMature'
    | 'matureLevel'
    | 'allowComments'
    | 'allowFreeDownload'
    | 'isAiGenerated'
    | 'noAi'
    | 'addWatermark'
    | 'displayResolution'
    | 'uploadMode'
  >
>;

const BEING_PUBLISHED = 'This post is being published right now. Try again in a few minutes.';

/**
 * Change the text and settings of a post that is not published yet, for the routes and the agent
 * tools.
 *
 * @param also what else must still be true of the post when the change is saved
 */
export async function editPost(
  post: Deviation,
  changes: PostChanges,
  also: Prisma.DeviationWhereInput = {}
): Promise<Deviation> {
  // The publisher works with the version it has read, so this edit would be lost. If it has not
  // read the post yet, the edit would go out after somebody approved another text.
  if (post.executionLockId || post.status === 'publishing') {
    throw new AppError(409, BEING_PUBLISHED);
  }

  const isStashCopyOutdated = changesStashCopy(post, changes);
  if (isStashCopyOutdated) await assertNotInBrowser(post.id);

  return prisma.$transaction(async (tx) => {
    const edited = await tx.deviation.updateMany({
      where: { id: post.id, status: post.status, executionLockId: null, ...also },
      data: { ...changes, updatedAt: new Date() },
    });
    if (edited.count === 0) {
      throw new AppError(409, 'This post changed or started publishing. Refresh and try again.');
    }
    if (isStashCopyOutdated) await markStashOutdated(tx, post.id);
    return tx.deviation.findUniqueOrThrow({ where: { id: post.id } });
  });
}
