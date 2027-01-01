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

import type { Job } from 'bullmq';
import type { PrismaClient } from '@prisma/client';

/** A post this process is publishing right now. */
export interface HeldPost {
  job: Job;
  deviationId: string;
  lockId: string;
  since: Date;
  /** True once this try is part of the post's count of tries. */
  isTryCounted: boolean;
}

const held = new Set<HeldPost>();

export function holdPost(job: Job, deviationId: string, lockId: string): HeldPost {
  const post = { job, deviationId, lockId, since: new Date(), isTryCounted: false };
  held.add(post);
  return post;
}

export function letGoOfPost(post: HeldPost): void {
  held.delete(post);
}

/** Long enough for this process to be gone when the next worker takes the post. */
const HAND_OVER_DELAY_MS = 10_000;

/**
 * Give up every post this process holds, because it has to stop in the middle of them.
 *
 * The lock goes first. No publish call can start without it, so what is saved on the files is
 * final after that: a file whose call was running stays `started`, and the next worker looks for
 * it in the gallery instead of sending it again. If this try made no publish call, it is not
 * counted. Then the job goes back to the queue. Otherwise it would wait for its own lock to run
 * out, and after that for recovery.
 */
export async function releaseHeldPosts(prisma: PrismaClient): Promise<void> {
  const results = await Promise.allSettled([...held].map((post) => release(prisma, post)));
  for (const result of results) {
    if (result.status === 'rejected') {
      console.error('[Publisher] Could not give up a post:', result.reason);
    }
  }
}

async function release(prisma: PrismaClient, post: HeldPost): Promise<void> {
  const { deviationId: id, lockId, job } = post;
  const released = await prisma.deviation.updateMany({
    where: { id, executionLockId: lockId },
    data: { executionLockId: null, executionLockedAt: null, updatedAt: new Date() },
  });
  if (released.count === 0) return; // It finished in the meantime

  const publishCalls = await prisma.deviationFile.count({
    where: { deviationId: id, publishStartedAt: { gte: post.since } },
  });
  if (publishCalls === 0 && post.isTryCounted) {
    await prisma.deviation.updateMany({
      where: { id, executionLockId: null, retryCount: { gt: 0 } },
      data: { retryCount: { decrement: 1 } },
    });
  }

  await job.moveToDelayed(Date.now() + HAND_OVER_DELAY_MS, job.token);
  console.log(
    `[Publisher] Gave up post ${id}, ${publishCalls > 0 ? 'which may be live' : 'nothing was sent'}`
  );
}
