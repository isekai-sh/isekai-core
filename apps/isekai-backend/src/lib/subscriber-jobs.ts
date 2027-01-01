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

/** Posts for subscribers that wait for the browser helper, or for the artist. */
import {
  helperState,
  MAY_BE_LIVE_MESSAGE,
  mayBeLive,
  NO_FILE_WAS_PUBLISHED,
  NOT_PAUSED,
  OPEN_JOB,
  RESET_JOB,
  STOPPED_JOB,
} from '@isekai/shared';
import type { PostProblem } from '@isekai/shared/api';
import { serverTimeZone } from '@isekai/shared/env';
import { formatDateTime } from '@isekai/shared/schedule';
import { prisma } from '../db/index.js';
import type { Prisma } from '../db/index.js';
import { AppError } from '../middleware/error.js';
import { publishDeviationNow } from '../queues/deviation-publisher.js';
import { afterCommit } from './after-commit.js';
import { assertNotPaused } from './pause.js';

/** A job that waits longer than this, although the helper is connected, is stuck. */
const LONG_WAIT_MS = 30 * 60_000;

/**
 * Saved on a check that a person asked for again. Passing it sends the image also if its
 * automation is off by then.
 */
const SEND_WHEN_CHECKED = 'sendWhenChecked';

export function isSentWhenChecked(job: { errorDetails: Prisma.JsonValue }): boolean {
  const { errorDetails: details } = job;
  return (
    typeof details === 'object' &&
    details !== null &&
    !Array.isArray(details) &&
    details[SEND_WHEN_CHECKED] === true
  );
}

/** Details of a failure that do not lose the mark of the job. */
export function detailsToSave(
  job: { errorDetails: Prisma.JsonValue },
  details: Record<string, unknown>
): Prisma.InputJsonObject {
  return {
    ...details,
    ...(isSentWhenChecked(job) ? { [SEND_WHEN_CHECKED]: true } : {}),
  } as Prisma.InputJsonObject;
}

/** Posts of the account that wait for the browser helper. */
export function waitsForHelper(userId: string): Prisma.DeviationWhereInput {
  return {
    userId,
    status: { in: ['draft', 'scheduled', 'uploading', 'publishing'] },
    subscriptionQueues: { some: OPEN_JOB },
  };
}

/** Why each of these posts is still waiting. Posts that wait as they should are left out. */
export async function waitProblems(
  userId: string,
  postIds: readonly string[]
): Promise<Map<string, PostProblem>> {
  const now = new Date();
  const [user, jobs] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { helperLastSeenAt: true } }),
    prisma.subscriptionQueue.findMany({
      where: { userId, deviationId: { in: [...postIds] }, ...OPEN_JOB },
      orderBy: { createdAt: 'asc' },
      select: {
        deviationId: true,
        errorMessage: true,
        status: true,
        updatedAt: true,
        deviation: { select: { status: true, errorMessage: true } },
      },
    }),
  ]);
  const helper = helperState(user?.helperLastSeenAt ?? null, now);
  const seen = helper.lastSeenAt
    ? formatDateTime(new Date(helper.lastSeenAt), serverTimeZone(), now)
    : null;

  const reasonFor = (job: (typeof jobs)[number]): string | null => {
    if (job.deviation.status !== 'draft') {
      // Its private copy is uploaded first
      const { errorMessage } = job.deviation;
      return errorMessage && `The private upload to DeviantArt is tried again: ${errorMessage}`;
    }
    if (job.errorMessage) return job.errorMessage;
    if (!seen) return 'Your browser helper has never connected.';
    if (helper.state !== 'connected') return `Your browser helper was last seen ${seen}.`;
    const isLate = job.status === 'pending' && now.getTime() - Number(job.updatedAt) > LONG_WAIT_MS;
    return isLate ? 'Your browser helper is connected, but has not taken this image yet.' : null;
  };
  return new Map(
    jobs.flatMap((job) => {
      const text = reasonFor(job);
      if (!text) return [];
      const at = job.updatedAt.toISOString();
      return [[job.deviationId, { text, fix: 'wait' as const, group: 'helper', at }]];
    })
  );
}

/**
 * Send an image for subscribers again that failed. Without a private copy it is uploaded first.
 * It is never shown to everyone.
 */
export async function retrySubscriberPost(userId: string, postId: string): Promise<void> {
  const post = await prisma.deviation.findFirst({
    where: { id: postId, userId },
    include: { files: true, subscriptionQueues: { where: STOPPED_JOB } },
  });
  if (!post) throw new AppError(404, 'Post not found');
  if (post.subscriptionQueues.length === 0 || !['draft', 'failed'].includes(post.status)) {
    throw new AppError(409, 'This post has no failed submission to subscribers.', {
      code: 'changed',
    });
  }
  if (mayBeLive(post.files)) {
    throw new AppError(409, MAY_BE_LIVE_MESSAGE, { code: 'may_be_live' });
  }
  await assertNotPaused(userId);

  const now = new Date();
  const needsUpload = post.status === 'failed' || !post.stashItemId;
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.deviation.updateMany({
      where: {
        id: post.id,
        status: post.status,
        executionLockId: null,
        executionVersion: post.executionVersion,
        user: NOT_PAUSED,
        ...NO_FILE_WAS_PUBLISHED,
      },
      data: {
        executionVersion: { increment: 1 },
        errorMessage: null,
        ...(needsUpload
          ? {
              status: 'scheduled',
              stashOnly: true,
              scheduledAt: now,
              actualPublishAt: now,
              jitterSeconds: 0,
              retryCount: 0,
            }
          : {}),
      },
    });
    const jobs = await tx.subscriptionQueue.updateMany({
      where: { deviationId: post.id, ...STOPPED_JOB },
      data: { ...RESET_JOB, errorDetails: { [SEND_WHEN_CHECKED]: true } },
    });
    if (claimed.count === 0 || jobs.count === 0) {
      throw new AppError(409, 'This post changed just now. Refresh and try again.', {
        code: 'changed',
      });
    }
  });
  if (needsUpload) {
    // If this fails, past-due recovery queues it
    await afterCommit('queue a private upload', () =>
      publishDeviationNow(post.id, userId, post.uploadMode)
    );
  }
}
