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

/** Pausing and resuming everything an account publishes. */
import {
  endPause,
  planHeldPosts,
  savePause,
  spaceOutHeldPosts,
  type MovedPost,
} from '@isekai/shared';
import type { PauseState, ResumeResult } from '@isekai/shared/api';
import { serverTimeZone } from '@isekai/shared/env';
import { logFailure } from '@isekai/shared/service';
import { prisma } from '../db/index.js';
import type { Prisma } from '../db/index.js';
import { AppError } from '../middleware/error.js';
import { scheduleDeviation } from '../queues/deviation-publisher.js';
import { afterCommit } from './after-commit.js';

const clock = () => ({ now: new Date(), timeZone: serverTimeZone() });

async function pauseOf(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { postingPausedAt: true, postingPausedUntil: true },
  });
  return user?.postingPausedAt
    ? { since: user.postingPausedAt, until: user.postingPausedUntil }
    : null;
}

/** The held posts with the times they get at the end of a pause, or if it ended now. */
function heldPosts(userId: string, until: Date | null) {
  const { now, timeZone } = clock();
  return planHeldPosts(prisma, userId, until && until > now ? until : now, { now, timeZone });
}

async function stateOf(userId: string, since: Date, until: Date | null): Promise<PauseState> {
  const times = (await heldPosts(userId, until)).filter((post) => !post.isPrivate);
  return {
    since: since.toISOString(),
    until: until?.toISOString() ?? null,
    waiting: times.length,
    firstAt: times[0]?.at.toISOString() ?? null,
    lastAt: times.at(-1)?.at.toISOString() ?? null,
  };
}

/** Null while posting is not paused. */
export async function getPause(userId: string): Promise<PauseState | null> {
  const pause = await pauseOf(userId);
  return pause && stateOf(userId, pause.since, pause.until);
}

function assertInFuture(until: Date | null): void {
  if (until && until <= new Date()) {
    throw new AppError(400, 'Choose a time in the future.', {
      fields: { until: 'Choose a time in the future.' },
    });
  }
}

/**
 * What pausing until then would do. Without a time: what resuming right now would do, also while
 * the pause has an end. Changes nothing.
 */
export async function previewPause(userId: string, until: Date | null): Promise<PauseState> {
  assertInFuture(until);
  const pause = await pauseOf(userId);
  return stateOf(userId, pause?.since ?? new Date(), until);
}

/** Also changes the end of a pause. `until` has to be in the future. */
export async function pausePosting(userId: string, until: Date | null): Promise<PauseState> {
  assertInFuture(until);
  await savePause(prisma, userId, until, new Date());
  const pause = await getPause(userId);
  // It may have been resumed in the meantime
  return pause ?? previewPause(userId, until);
}

/** The new times are saved, so past-due recovery finds a post that cannot be queued here. */
async function queueMoved(moved: MovedPost[]): Promise<ResumeResult> {
  await afterCommit('queue posts with a new time', async () => {
    for (const post of moved) {
      try {
        await scheduleDeviation(post.id, post.userId, post.at, post.uploadMode);
      } catch (error) {
        logFailure(`[Pause] Could not queue post ${post.id}:`, error);
      }
    }
  });
  return {
    moved: moved
      .filter((post) => !post.isPrivate)
      .map(({ id, at }) => ({ id, at: at.toISOString() })),
  };
}

/** Gives overdue posts new times and queues them. Does nothing if posting is not paused. */
export async function resumePosting(userId: string): Promise<ResumeResult> {
  return queueMoved((await endPause(prisma, userId, clock())) ?? []);
}

/**
 * The same new times, for an account that was connected to DeviantArt again. Call it once the
 * account is saved as connected, instead of queueing its posts. Does nothing during a pause.
 */
export async function spaceOutOverdue(userId: string): Promise<ResumeResult> {
  return queueMoved(await spaceOutHeldPosts(prisma, userId, clock()));
}

/**
 * Throws the 409 `posting_paused`. For Publish now, Retry and agents. The publisher checks again
 * when it takes the post.
 */
export async function assertNotPaused(
  userId: string,
  db: Pick<Prisma.TransactionClient, 'user'> = prisma
): Promise<void> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { postingPausedAt: true },
  });
  if (user?.postingPausedAt) {
    throw new AppError(409, 'Posting is paused. Resume it first.', { code: 'posting_paused' });
  }
}

/** When the held posts would go out, by id. Empty while posting is not paused. */
export async function expectedTimes(userId: string): Promise<Map<string, Date>> {
  const pause = await pauseOf(userId);
  if (!pause) return new Map();
  return new Map((await heldPosts(userId, pause.until)).map((post) => [post.id, post.at]));
}
