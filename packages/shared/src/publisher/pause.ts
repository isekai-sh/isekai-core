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

import type { Prisma, PrismaClient, UploadMode } from '@prisma/client';
import { plannedTimes } from '../automations/forecast.js';
import { skipDueTimes } from '../automations/runs.js';
import { notBeingPublished } from './execution-lock.js';
import { CHECKING_MESSAGE } from './file-state.js';
import { resumeTimes } from './resume-times.js';

/**
 * Pausing everything an account publishes, and going on afterwards.
 *
 * `users.posting_paused_at` alone decides. The publisher takes a post only while it is empty, in
 * the same statement, so nothing starts once a pause is saved. Posts keep their times until
 * posting goes on; then the overdue ones get new times. An account that was connected to
 * DeviantArt again goes on the same way.
 */

/** Filter for accounts whose posts may go out. */
export const NOT_PAUSED = { postingPausedAt: null } satisfies Prisma.UserWhereInput;

/** Hundreds of posts take longer than the 5 seconds Prisma allows. */
const MANY_POSTS = { timeout: 60_000, maxWait: 10_000 };
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export interface MovedPost {
  id: string;
  userId: string;
  uploadMode: UploadMode;
  at: Date;
  /** It only gets a private copy, so nobody sees it go out */
  isPrivate: boolean;
}

/** Posts that should have gone out by then. Their new times are not saved yet. */
export async function planHeldPosts(
  db: Prisma.TransactionClient,
  userId: string,
  resumeAt: Date,
  { now, timeZone }: { now: Date; timeZone: string }
): Promise<(MovedPost & { was: Date })[]> {
  const isOnItsWay = { userId, status: { in: ['scheduled' as const, 'publishing' as const] } };
  const held = await db.deviation.findMany({
    where: { ...isOnItsWay, actualPublishAt: { lte: resumeAt }, ...notBeingPublished() },
    orderBy: [{ actualPublishAt: 'asc' }, { id: 'asc' }],
    select: { id: true, userId: true, uploadMode: true, actualPublishAt: true, stashOnly: true },
  });
  if (held.length === 0) return [];

  const posts = held.filter(({ stashOnly }) => !stashOnly);
  const old = posts.map(({ actualPublishAt }) => actualPublishAt!);
  const span = posts.length > 0 ? Number(old.at(-1)) - Number(old[0]) : 0;
  const to = new Date(Number(resumeAt) + span + posts.length * 6 * 60 * MINUTE + DAY);
  const [later, runs] = await Promise.all([
    db.deviation.findMany({
      where: { ...isOnItsWay, stashOnly: false, actualPublishAt: { gt: resumeAt, lte: to } },
      select: { actualPublishAt: true },
    }),
    plannedTimes(db, userId, { now, from: resumeAt, to, timeZone }),
  ]);
  const taken = [...later.map(({ actualPublishAt }) => actualPublishAt!), ...runs];
  const times = resumeTimes(old, taken, resumeAt);

  // Private copies need no gaps: they go one after another, before the posts
  const start = Math.floor(Number(resumeAt) / MINUTE) * MINUTE;
  let copies = 0;
  let index = 0;
  return held.map(({ actualPublishAt, stashOnly, ...post }) => ({
    ...post,
    was: actualPublishAt!,
    isPrivate: stashOnly,
    at: stashOnly ? new Date(start + ++copies * MINUTE) : times[index++],
  }));
}

/** Give overdue posts new times, in the transaction that lets them go out again. */
async function moveHeldPosts(
  tx: Prisma.TransactionClient,
  userId: string,
  now: Date,
  timeZone: string
): Promise<MovedPost[]> {
  const moved: MovedPost[] = [];
  for (const { was, ...post } of await planHeldPosts(tx, userId, now, { now, timeZone })) {
    const where = {
      id: post.id,
      status: { in: ['scheduled' as const, 'publishing' as const] },
      actualPublishAt: was,
      ...notBeingPublished(),
    };
    const saved = await tx.deviation.updateMany({
      where,
      data: {
        status: 'scheduled',
        scheduledAt: post.at,
        actualPublishAt: post.at,
        jitterSeconds: 0,
        retryCount: 0,
        updatedAt: now,
      },
    });
    if (saved.count === 0) continue;
    moved.push(post);
    // Why it waited is over. Whether it is live already is still to be found out
    await tx.deviation.updateMany({
      where: { id: post.id, errorMessage: { not: CHECKING_MESSAGE } },
      data: { errorMessage: null, updatedAt: now },
    });
  }
  return moved;
}

async function lockForChange(tx: Prisma.TransactionClient, userId: string) {
  await tx.$queryRaw`SELECT 1 FROM "users" WHERE "id" = ${userId} FOR NO KEY UPDATE`;
  return tx.user.findUnique({
    where: { id: userId },
    select: { postingPausedAt: true, postingPausedUntil: true },
  });
}

/** Save a pause, or a new end for one. */
export async function savePause(
  prisma: PrismaClient,
  userId: string,
  until: Date | null,
  now: Date
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const account = await lockForChange(tx, userId);
    await tx.user.update({
      where: { id: userId },
      data: { postingPausedAt: account?.postingPausedAt ?? now, postingPausedUntil: until },
    });
    // "Publish now" that has not started yet waits like the others
    await tx.deviation.updateMany({
      where: { userId, status: 'publishing', ...notBeingPublished() },
      data: { status: 'scheduled', updatedAt: now },
    });
  }, MANY_POSTS);
}

/**
 * End a pause. Queue the returned posts afterwards: recovery finds one that could not be queued.
 *
 * @param onlyIfOver leave a pause alone that has no end or ends later
 * @returns null if there is nothing to end, also when somebody else was faster
 */
export async function endPause(
  prisma: PrismaClient,
  userId: string,
  { now, timeZone, onlyIfOver = false }: { now: Date; timeZone: string; onlyIfOver?: boolean }
): Promise<MovedPost[] | null> {
  return prisma.$transaction(async (tx) => {
    const account = await lockForChange(tx, userId);
    if (!account?.postingPausedAt) return null;
    const until = account.postingPausedUntil;
    const isOver = until !== null && until <= now;
    if (onlyIfOver && !isOver) return null;

    // A time of an automation that fell into the pause is skipped; one at its very end runs
    const before = isOver ? new Date(Number(until) - 1) : now;
    await skipDueTimes(tx, userId, before, timeZone);
    await tx.user.update({
      where: { id: userId },
      data: { postingPausedAt: null, postingPausedUntil: null },
    });
    return moveHeldPosts(tx, userId, now, timeZone);
  }, MANY_POSTS);
}

/** New times for what became overdue while an account could not publish, unless it is paused. */
export async function spaceOutHeldPosts(
  prisma: PrismaClient,
  userId: string,
  { now, timeZone }: { now: Date; timeZone: string }
): Promise<MovedPost[]> {
  return prisma.$transaction(async (tx) => {
    const account = await lockForChange(tx, userId);
    if (!account || account.postingPausedAt) return [];
    return moveHeldPosts(tx, userId, now, timeZone);
  }, MANY_POSTS);
}
