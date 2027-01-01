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
 * What can happen to posts before they are scheduled: keep, move to trash and restore. Shared by
 * the routes and the agent tools. Each is one conditional change, so whoever comes second, such as
 * an automation that takes the same draft, finds it gone.
 */

import type { Prisma } from '../db/index.js';
import { prisma } from '../db/index.js';
import { lockPosts, THUMBNAIL_VERSION } from '@isekai/shared/storage';
import { env } from './env.js';

type Tx = Prisma.TransactionClient;

const DAY_MS = 24 * 60 * 60 * 1000;

interface Posts {
  userId: string;
  postIds: string[];
}

/** A draft that nothing has taken yet. */
const FREE_DRAFT = { status: 'draft', scheduledAt: null, executionLockId: null } as const;

/** Accept images waiting for review. They become drafts that somebody has looked at. */
export async function approveReviewed({ userId, postIds }: Posts): Promise<string[]> {
  const now = new Date();
  const approved = await prisma.deviation.updateManyAndReturn({
    where: { id: { in: postIds }, userId, status: 'review' },
    data: { status: 'draft', curationStatus: 'curated', curatedAt: now, updatedAt: now },
    select: { id: true },
  });
  return approved.map((post) => post.id);
}

/** Mark drafts as looked at. Automations take those first. */
export async function keepDrafts({ userId, postIds }: Posts): Promise<string[]> {
  const now = new Date();
  const kept = await prisma.deviation.updateManyAndReturn({
    where: { id: { in: postIds }, userId, ...FREE_DRAFT },
    data: { curationStatus: 'curated', curatedAt: now, updatedAt: now },
    select: { id: true },
  });
  return kept.map((post) => post.id);
}

/**
 * Move posts to the trash, where they stay for the days the instance is set to. `trashedFrom`
 * remembers where `restoreFromTrash` has to put them: rejected images go back to review.
 *
 * @param also what else must be true of a post
 * @returns the ids that were moved. Others were not in `from` any more.
 */
export async function moveToTrash(
  tx: Tx,
  {
    userId,
    postIds,
    from,
    also = {},
  }: Posts & { from: 'review' | 'draft'; also?: Prisma.DeviationWhereInput }
): Promise<string[]> {
  const now = new Date();
  const moved = await tx.deviation.updateManyAndReturn({
    where: { AND: [{ id: { in: postIds }, userId, ...FREE_DRAFT, status: from }, also] },
    data: {
      status: 'trashed',
      trashedFrom: from,
      discardedAt: now,
      purgeAfter: new Date(now.getTime() + env.DRAFT_TRASH_RETENTION_DAYS * DAY_MS),
      purgeStartedAt: null,
      updatedAt: now,
    },
    select: { id: true },
  });
  const ids = moved.map((post) => post.id);
  if (ids.length === 0) return ids;

  // Stop pending work and revoke an active media lease in the same transaction. Ready
  // thumbnails stay ready for a restore.
  await tx.deviationFile.updateMany({
    where: {
      deviationId: { in: ids },
      thumbnailStatus: { in: ['pending', 'processing', 'failed'] },
    },
    data: {
      thumbnailStatus: 'skipped',
      thumbnailLeaseId: null,
      thumbnailLeaseExpiresAt: null,
      thumbnailUpdatedAt: now,
    },
  });
  return ids;
}

/** Put posts back where they were before the trash. Returns those that were still there. */
export async function restoreFromTrash(
  tx: Tx,
  { userId, postIds }: Posts
): Promise<{ id: string; status: 'review' | 'draft' }[]> {
  const now = new Date();
  await lockPosts(tx, postIds);
  const trashed = await tx.deviation.findMany({
    where: { id: { in: postIds }, userId, status: 'trashed', purgeStartedAt: null },
    select: { id: true, trashedFrom: true },
  });
  const restored = trashed.map(({ id, trashedFrom }) => ({
    id,
    status: trashedFrom === 'review' ? ('review' as const) : ('draft' as const),
  }));

  for (const status of ['review', 'draft'] as const) {
    const ids = restored.filter((post) => post.status === status).map((post) => post.id);
    if (ids.length === 0) continue;
    await tx.deviation.updateMany({
      where: { id: { in: ids } },
      data: {
        status,
        trashedFrom: null,
        discardedAt: null,
        purgeAfter: null,
        updatedAt: now,
      },
    });
  }

  // The thumbnail reconciler will safely requeue image work stopped by the trash
  await tx.deviationFile.updateMany({
    where: {
      deviationId: { in: restored.map((post) => post.id) },
      mimeType: { startsWith: 'image/' },
      thumbnailStatus: 'skipped',
      thumbnailVersion: { lt: THUMBNAIL_VERSION },
    },
    data: {
      thumbnailStatus: 'pending',
      thumbnailUpdatedAt: now,
      thumbnailNextAttemptAt: null,
    },
  });
  return restored;
}
