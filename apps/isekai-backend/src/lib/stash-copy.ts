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

import { FILE_CAN_BE_SENT, filesInOrder } from '@isekai/shared';
import { Prisma, prisma } from '../db/index.js';
import type { Deviation } from '../db/index.js';
import { AppError } from '../middleware/error.js';

/** What the publisher sends with a Sta.sh upload, so changing it makes the copy outdated. */
const UPLOADED_FIELDS = [
  'title',
  'description',
  'categoryPath',
  'isMature',
  'matureLevel',
  'allowComments',
  'allowFreeDownload',
  'isAiGenerated',
  'addWatermark',
  'displayResolution',
] as const;

/** How long a browser keeps a subscription job without a sign of life. */
export const BROWSER_LEASE_MS = 10 * 60 * 1000;

export function changesStashCopy(
  deviation: Deviation,
  data: Partial<Record<(typeof UPLOADED_FIELDS)[number], unknown>>
): boolean {
  return UPLOADED_FIELDS.some(
    (field) => data[field] !== undefined && data[field] !== (deviation[field] ?? null)
  );
}

/** Refuse a change while the browser works with the Sta.sh copy of this post. */
export async function assertNotInBrowser(deviationId: string): Promise<void> {
  const inBrowser = await prisma.subscriptionQueue.count({
    where: {
      deviationId,
      status: 'processing',
      lockedAt: { gte: new Date(Date.now() - BROWSER_LEASE_MS) },
    },
  });
  if (inBrowser > 0) {
    throw new AppError(
      409,
      'This draft is being prepared for subscribers in the browser. Try again in a few minutes.'
    );
  }
}

/**
 * Mark the Sta.sh copies of a post as out of date. The next upload overwrites the same
 * items, so the ids and links that waiting subscriber submissions use stay valid.
 *
 * Their dry runs looked at the old copy, so they run again. Live submissions wait for that.
 */
export async function markStashOutdated(
  tx: Prisma.TransactionClient,
  deviationId: string
): Promise<void> {
  const outdated = await tx.deviationFile.updateMany({
    where: { deviationId, stashItemId: { not: null }, ...FILE_CAN_BE_SENT },
    data: { stashOutdated: true },
  });
  if (outdated.count === 0) return;

  await tx.subscriptionQueue.updateMany({
    where: { deviationId, dryRun: true, status: { in: ['completed', 'processing'] } },
    data: {
      status: 'pending',
      attempts: 0,
      processingBy: null,
      lockedAt: null,
      completedAt: null,
      result: Prisma.DbNull,
      screenshotKey: null,
    },
  });
}

/**
 * After files were added, removed or reordered, in the same transaction: the post's Sta.sh item is the one of its
 * first file. If another image is first now, that item gets the new image.
 */
export async function syncStashItem(
  tx: Prisma.TransactionClient,
  deviationId: string,
  removed: { stashItemId: string | null; publishState: string }[] = []
): Promise<void> {
  const post = await tx.deviation.findUnique({
    where: { id: deviationId },
    include: { files: true },
  });
  if (!post?.stashItemId) return;

  const [first] = filesInOrder(post.files);
  const itemId = post.stashItemId;
  if (first?.stashItemId === itemId) return;

  const canBeSent = (file: { publishState: string }) =>
    file.publishState === 'pending' || file.publishState === 'failed';
  const owner =
    post.files.find((file) => file.stashItemId === itemId) ??
    removed.find((file) => file.stashItemId === itemId);
  const isUsedUp = owner !== undefined && !canBeSent(owner);

  if (first?.stashItemId || isUsedUp) {
    await tx.deviation.update({
      where: { id: deviationId },
      data: { stashItemId: first?.stashItemId ?? null },
    });
  } else if (first && canBeSent(first)) {
    await tx.deviationFile.updateMany({
      where: { deviationId, stashItemId: itemId },
      data: { stashItemId: null },
    });
    await tx.deviationFile.update({ where: { id: first.id }, data: { stashItemId: itemId } });
  }
  await markStashOutdated(tx, deviationId);
}
