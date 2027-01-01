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

import type { PrismaClient } from '@prisma/client';
import { WAITS_FOR_HELPER } from '../subscriptions/jobs.js';
import { MAY_BE_LIVE_MESSAGE } from './file-state.js';

/**
 * The one way a post leaves the schedule without being published.
 *
 * Scheduling, publishing, curation and automations all refuse a draft that still
 * has a date, so every return to draft and every failure must clear the schedule
 * in the same update. Spread the result into the update's `data`.
 */
const UNSCHEDULED = {
  scheduledAt: null,
  actualPublishAt: null,
  jitterSeconds: 0,
  scheduledByAgentKeyId: null,
} as const;

/**
 * Omit `errorMessage` to keep the saved one; pass null to clear it. What a draft was scheduled for
 * before does not count any more, so `stashOnly` goes: otherwise the next publish would only
 * upload a private copy.
 */
export function returnToDraft(errorMessage?: string | null) {
  return {
    status: 'draft' as const,
    ...UNSCHEDULED,
    stashOnly: false,
    ...(errorMessage === undefined ? {} : { errorMessage }),
  };
}

/** Failed posts are left out of automations and wait on the Failed page for the artist. */
export function markFailed(errorMessage: string, failedAt = new Date()) {
  return { status: 'failed' as const, ...UNSCHEDULED, errorMessage, failedAt };
}

/**
 * End a post that will not be retried, with the reason. Shared by the publisher and
 * the recovery jobs, so every way of giving up leaves the same state: the post waits as failed,
 * where no automation takes it again. If it was only to get a private copy it keeps
 * `stashOnly`, so a retry uploads it again and does not show it to everyone. The reason is also
 * on its job for subscribers and on the run that took it.
 *
 * @returns false if the post is no longer on its way out, for example cancelled
 */
export async function stopPublishing(
  prisma: PrismaClient,
  post: { id: string; stashOnly: boolean },
  errorMessage: string
): Promise<boolean> {
  const stopped = await prisma.deviation.updateMany({
    where: { id: post.id, status: { in: ['scheduled', 'uploading', 'publishing'] } },
    data: {
      ...markFailed(errorMessage),
      // A lock left by a dead worker would block the artist's next try
      executionLockId: null,
      executionLockedAt: null,
      updatedAt: new Date(),
    },
  });
  if (stopped.count === 0) return false;

  if (post.stashOnly) {
    await prisma.subscriptionQueue.updateMany({
      where: { deviationId: post.id, status: 'pending' },
      data: { status: 'failed', errorMessage, completedAt: new Date() },
    });
    // The run took the image, but nothing will go out. Only this is a better reason than waiting
    await prisma.automationExecutionLog.updateMany({
      where: {
        posts: { some: { id: post.id } },
        OR: [{ reasonCode: null }, { reasonCode: { in: WAITS_FOR_HELPER } }],
      },
      data: {
        reasonCode: 'upload_failed',
        errorMessage: `A private upload to DeviantArt failed: ${errorMessage}`,
      },
    });
  }
  return true;
}

/**
 * End a post with a file that may already be live. It waits as failed until the artist
 * answers, and its `unknown` file keeps every publishing path away from it.
 */
export async function stopAsMayBeLive(prisma: PrismaClient, post: { id: string }): Promise<void> {
  await prisma.$transaction([
    prisma.deviationFile.updateMany({
      where: { deviationId: post.id, publishState: 'started' },
      data: { publishState: 'unknown' },
    }),
    prisma.deviation.updateMany({
      where: { id: post.id, status: { in: ['scheduled', 'uploading', 'publishing'] } },
      data: {
        ...markFailed(MAY_BE_LIVE_MESSAGE),
        stashOnly: false,
        executionLockId: null,
        executionLockedAt: null,
        updatedAt: new Date(),
      },
    }),
    prisma.subscriptionQueue.updateMany({
      where: { deviationId: post.id, status: 'pending' },
      data: { status: 'failed', errorMessage: MAY_BE_LIVE_MESSAGE, completedAt: new Date() },
    }),
  ]);
}

/** Reason shown when every try ended without a result, as when the worker dies. */
export function interruptedMessage(tries: number): string {
  return `Publishing stopped after ${tries} tries that did not finish. Please try again.`;
}
