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

import { FILE_MAY_BE_LIVE, notBeingPublished } from '@isekai/shared';
import { deletePosts } from '@isekai/shared/storage';
import type { Store } from 'express-session';
import type { Redis } from 'ioredis';
import { prisma } from '../db/index.js';
import type { Prisma } from '../db/index.js';
import { AppError } from '../middleware/error.js';
import { cancelScheduledDeviation } from '../queues/deviation-publisher.js';
import { cancelGenerationRun } from '../queues/generation.js';
import { afterCommit } from './after-commit.js';
import { CACHE_PREFIX, CACHE_VERSION, CacheNamespace } from './cache-keys.js';
import { logger } from './logger.js';
import { RedisClientManager } from './redis-client.js';
import { removeFromAllSessions } from './session-accounts.js';

type Tx = Prisma.TransactionClient;

export interface CleanupResult {
  userId: string;
  jobsCancelled: number;
  filesQueued: number;
  cacheKeysDeleted: number;
}

/** A large account takes longer than the 5 seconds Prisma allows by default. */
const REMOVAL_TIMEOUT = { maxWait: 10_000, timeout: 5 * 60_000 };
const MAX_TRIES = 3;

const mayBeLivePosts = { files: { some: FILE_MAY_BE_LIVE } };

/** How many posts of each account may already be live, by DeviantArt id. */
export async function countMayBeLivePosts(): Promise<Map<string, number>> {
  const users = await prisma.user.findMany({
    select: {
      deviantartId: true,
      _count: { select: { deviations: { where: mayBeLivePosts } } },
    },
  });
  return new Map(users.map((user) => [user.deviantartId, user._count.deviations]));
}

const posts = (count: number) => (count === 1 ? '1 post' : `${count} posts`);

async function assertRemovable(tx: Tx, userId: string, isWarned: boolean): Promise<void> {
  const total = await tx.deviation.count({ where: { userId } });
  const resting = await tx.deviation.count({ where: { userId, ...notBeingPublished() } });
  if (total > resting) {
    throw new AppError(
      409,
      `This member has ${posts(total - resting)} being published right now. Try again in a few minutes.`
    );
  }

  const uncertain = await tx.deviation.count({ where: { userId, ...mayBeLivePosts } });
  if (uncertain > 0 && !isWarned) {
    throw new AppError(
      409,
      `This member has ${posts(uncertain)} that may already be live on DeviantArt. Check first: removing the member also deletes the original images.`
    );
  }
}

/** Every record of a user, in an order that each foreign key allows. */
async function deleteUserRecords(tx: Tx, userId: string): Promise<number> {
  const owned = { where: { userId } };

  // Before the price presets they point at
  await tx.saleQueue.deleteMany(owned);
  await tx.subscriptionQueue.deleteMany(owned);
  const { files } = await deletePosts(tx, { userId });
  await tx.automation.deleteMany(owned); // With rules, default values and logs
  await tx.pricePreset.deleteMany(owned);

  // Runs before their stored workflows, recipes before their connections
  await tx.generationRun.deleteMany(owned);
  await tx.generationWorkflow.deleteMany(owned);
  await tx.generationRecipe.deleteMany(owned);
  await tx.comfyConnection.deleteMany(owned);

  await tx.galleryCache.deleteMany(owned);
  await tx.browseCache.deleteMany(owned);
  await tx.noteFolder.deleteMany(owned); // With the labels put on them
  await tx.noteLabel.deleteMany(owned);
  await tx.noteTemplate.deleteMany(owned);
  await tx.template.deleteMany(owned);
  await tx.apiKey.deleteMany(owned);

  // Their own agent keys with all that hangs on them, then what other keys did to this account.
  // A logged call goes if it touched no other account.
  await tx.agentKey.deleteMany(owned);
  await tx.agentRequest.deleteMany(owned);
  await tx.agentActivity.deleteMany({
    where: { accounts: { some: { userId }, every: { userId } } },
  });
  await tx.agentActivityAccount.deleteMany(owned);
  await tx.agentKeyAccount.deleteMany(owned);

  await tx.adminRole.deleteMany(owned);

  await tx.user.delete({ where: { id: userId } });
  return files;
}

async function removeRecords(tx: Tx, member: { id: string; daUserId: string }, isWarned: boolean) {
  // Stops all new work of this account first: nothing can be created for a user whose row is
  // locked, and no worker can take a locked post. What waits finds the account gone.
  const [user] = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "users" WHERE "deviantart_id" = ${member.daUserId} FOR UPDATE
  `;

  let removed = null;
  if (user) {
    await tx.$queryRaw`
      SELECT "id" FROM "deviations" WHERE "user_id" = ${user.id} ORDER BY "id" FOR UPDATE
    `;
    await assertRemovable(tx, user.id, isWarned);

    const queued = await tx.deviation.findMany({
      where: { userId: user.id, status: { in: ['scheduled', 'uploading', 'publishing'] } },
      select: { id: true },
    });
    const runs = await tx.generationRun.findMany({
      where: { userId: user.id, status: 'queued' },
      select: { id: true },
    });
    removed = {
      userId: user.id,
      files: await deleteUserRecords(tx, user.id),
      postIds: queued.map((post) => post.id),
      runIds: runs.map((run) => run.id),
    };
  }

  const members = await tx.instanceUser.deleteMany({
    where: { id: member.id, role: { not: 'admin' } },
  });
  if (members.count === 0) {
    throw new AppError(409, 'This member was changed or removed meanwhile. Refresh and try again.');
  }
  return removed;
}

/** Two transactions waited for each other and Postgres undid this one. */
function isDeadlock(error: unknown): boolean {
  const { code, message } = error as { code?: string; message?: string };
  return code === 'P2034' || /40P01|deadlock detected/i.test(message ?? '');
}

/** Redis cache of one user */
async function clearUserRedisCache(userId: string): Promise<number> {
  const redis: Redis | null = await RedisClientManager.getClient();
  if (!redis) return 0;

  const namespaces = [
    CacheNamespace.BROWSE,
    CacheNamespace.ANALYTICS,
    CacheNamespace.MESSAGES,
    CacheNamespace.GALLERY,
    CacheNamespace.DEVIATION,
  ];

  let deleted = 0;
  for (const namespace of namespaces) {
    const keys = await redis.keys(`${CACHE_PREFIX}:${CACHE_VERSION}:${namespace}:user:${userId}:*`);
    if (keys.length > 0) deleted += await redis.del(...keys);
  }
  return deleted;
}

/**
 * Remove a team member and everything of their account.
 *
 * All records go in one transaction, so a failure leaves the account complete, with its
 * images. Jobs, sessions and caches are cleared after that. They are useless without the
 * account, so a failure there is only logged.
 *
 * @returns null if the member had no account data
 */
export async function removeMember(
  member: { id: string; daUserId: string },
  { isWarned, sessionStore }: { isWarned: boolean; sessionStore?: Store }
): Promise<CleanupResult | null> {
  let removed: Awaited<ReturnType<typeof removeRecords>>;
  for (let attempt = 1; ; attempt++) {
    try {
      removed = await prisma.$transaction(
        (tx) => removeRecords(tx, member, isWarned),
        REMOVAL_TIMEOUT
      );
      break;
    } catch (error) {
      if (!isDeadlock(error) || attempt === MAX_TRIES) throw error;
      logger.warn('Member removal met other work of the account, trying again', { attempt });
    }
  }
  if (!removed) return null;
  const { userId, files, postIds, runIds } = removed;

  let jobsCancelled = 0;
  await afterCommit('cancel the jobs of a removed member', async () => {
    for (const id of postIds) {
      // One that just started cannot be removed. It finds no post and ends.
      if (await cancelScheduledDeviation(id).catch(() => false)) jobsCancelled++;
    }
    for (const id of runIds) {
      if (await cancelGenerationRun(id).catch(() => false)) jobsCancelled++;
    }
  });
  await afterCommit('sign out a removed member everywhere', async () => {
    if (sessionStore) await removeFromAllSessions(sessionStore, userId);
  });
  const cacheKeysDeleted =
    (await afterCommit('clear the cache of a removed member', () => clearUserRedisCache(userId))) ??
    0;

  return { userId, jobsCancelled, filesQueued: files, cacheKeysDeleted };
}
