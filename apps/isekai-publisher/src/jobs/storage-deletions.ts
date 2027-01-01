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

import { createStorageService, getS3ConfigFromEnv } from '@isekai/shared/storage';
import { logFailure } from '@isekai/shared/service';
import { prisma, type StorageDeletion } from '../db/index.js';

/**
 * Deletes the stored objects listed in `storage_deletions`.
 *
 * The list is in Postgres, so nothing is lost if Redis or this worker is down. A row stays
 * until its object is gone. It is tried again after growing waits, and never given up: a
 * dropped row would leave an object in storage that nothing knows about. There is at most one
 * row per object, and rows that keep failing are reported every hour.
 */

const TICK_MS = 30_000;
const TIMEOUT_MS = 30_000;
/** How long a claimed row belongs to one worker. Much longer than its request can take. */
const LEASE_MS = 10 * 60_000;
const CONCURRENCY = 10;

const FIRST_WAIT_MS = 60_000;
const MAX_WAIT_MS = 6 * 60 * 60_000;
const MAX_ERROR_LENGTH = 500;

/** Tries after which a row is reported, about an hour after the first one. */
const REPORT_AFTER_TRIES = 6;
const REPORT_EVERY_MS = 60 * 60_000;

const storage = createStorageService(getS3ConfigFromEnv());

let timer: NodeJS.Timeout | undefined;
let currentRun: Promise<number> | undefined;
let isStopping = false;
let lastReportAt = 0;

/** 1, 2, 4, 8 ... minutes, at most 6 hours. */
export function waitAfter(attempts: number): number {
  return Math.min(FIRST_WAIT_MS * 2 ** Math.min(attempts - 1, 20), MAX_WAIT_MS);
}

/**
 * True if a file still needs the object, or needs the image it was made from, or if it is the
 * picture that a published post kept.
 */
async function isInUse(storageKey: string): Promise<boolean> {
  const original = storageKey.split('.derivatives/')[0];
  const files = await prisma.deviationFile.count({
    where: { storageKey: { in: [...new Set([storageKey, original])] } },
  });
  return (
    files > 0 ||
    (await prisma.deviationFileVariant.count({ where: { storageKey } })) > 0 ||
    (await prisma.deviation.count({ where: { thumbnailKey: storageKey } })) > 0
  );
}

/** @returns false if it failed and has to be tried again */
async function processRow(row: StorageDeletion): Promise<boolean> {
  // The time doubles as the claim. Only one worker can move it, and everything after this
  // only changes the row while it still has the time set here.
  const claimedUntil = new Date(Date.now() + LEASE_MS);
  const claimed = await prisma.storageDeletion.updateMany({
    where: { id: row.id, nextAttemptAt: row.nextAttemptAt },
    data: { nextAttemptAt: claimedUntil, attempts: { increment: 1 } },
  });
  if (claimed.count === 0) return true;
  const mine = { id: row.id, nextAttemptAt: claimedUntil };

  try {
    if (!(await isInUse(row.storageKey))) {
      await storage.delete(row.storageKey, { timeoutMs: TIMEOUT_MS });
    }
    await prisma.storageDeletion.deleteMany({ where: mine });
    return true;
  } catch (error) {
    const attempts = row.attempts + 1;
    await prisma.storageDeletion.updateMany({
      where: mine,
      data: {
        nextAttemptAt: new Date(Date.now() + waitAfter(attempts)),
        lastError: (error instanceof Error ? error.message : String(error)).slice(
          0,
          MAX_ERROR_LENGTH
        ),
      },
    });
    return false;
  }
}

async function runOnce(): Promise<number> {
  let done = 0;
  while (!isStopping) {
    const rows = await prisma.storageDeletion.findMany({
      where: { nextAttemptAt: { lte: new Date() } },
      orderBy: [{ nextAttemptAt: 'asc' }, { id: 'asc' }],
      take: CONCURRENCY,
    });
    if (rows.length === 0) break;

    const results = await Promise.all(rows.map(processRow));
    const succeeded = results.filter(Boolean).length;
    done += succeeded;
    // Storage is probably down, so the rest waits for the next run
    if (succeeded === 0) break;
  }
  await reportFailing();
  return done;
}

/** Work through all rows that are due. A call during a run joins that run. */
export function drainStorageDeletions(): Promise<number> {
  currentRun ??= runOnce().finally(() => {
    currentRun = undefined;
  });
  return currentRun;
}

const FAILING = { attempts: { gte: REPORT_AFTER_TRIES } };

/** For the metrics: rows that are due or being retried, and how many of them keep failing. */
export async function countStorageDeletions(): Promise<{ pending: number; failing: number }> {
  const [pending, failing] = await Promise.all([
    prisma.storageDeletion.count({
      // Uploads that are not finished yet have a later time and no tries
      where: { OR: [{ nextAttemptAt: { lte: new Date() } }, { attempts: { gt: 0 } }] },
    }),
    prisma.storageDeletion.count({ where: FAILING }),
  ]);
  return { pending, failing };
}

async function reportFailing(): Promise<void> {
  if (Date.now() - lastReportAt < REPORT_EVERY_MS) return;
  const failing = await prisma.storageDeletion.count({ where: FAILING });
  if (failing === 0) return;

  lastReportAt = Date.now();
  const oldest = await prisma.storageDeletion.findFirst({
    where: FAILING,
    orderBy: { createdAt: 'asc' },
  });
  console.error(`[Storage Deletions] ${failing} objects cannot be deleted from storage`, {
    oldest: oldest?.storageKey,
    since: oldest?.createdAt.toISOString(),
    attempts: oldest?.attempts,
    lastError: oldest?.lastError,
  });
}

export function startStorageDeletions(): void {
  isStopping = false;
  const tick = () =>
    void drainStorageDeletions().catch((error) =>
      logFailure('[Storage Deletions] Run failed:', error)
    );
  tick();
  timer = setInterval(tick, TICK_MS);
  console.log(`[Storage Deletions] Started (runs every ${TICK_MS / 1000} seconds)`);
}

/** Start nothing new and wait for the objects being deleted right now. */
export async function stopStorageDeletions(): Promise<void> {
  isStopping = true;
  clearInterval(timer);
  await currentRun?.catch(() => undefined);
}
