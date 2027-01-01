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

import {
  isFullyLive,
  MAY_BE_LIVE_MESSAGE,
  markFailed,
  mayBeLive,
  NO_FILE_MAY_BE_LIVE,
  returnToDraft,
} from '@isekai/shared';
import { isRedisUnavailable } from '@isekai/shared/redis';
import { logFailure } from '@isekai/shared/service';
import { prisma } from '../db/index.js';
import type { Deviation, Prisma } from '../db/index.js';
import { AppError, ServiceUnavailableError } from '../middleware/error.js';
import {
  cancelScheduledDeviation,
  publishDeviationNow,
  scheduleDeviation,
} from '../queues/deviation-publisher.js';
import { afterCommit } from './after-commit.js';
import { serializeDeviationFiles } from './deviation-files.js';
import { assertNotPaused } from './pause.js';

/**
 * Scheduling actions on one post, shared by the single and batch routes.
 *
 * Each changes the post with one conditional update, so it fails cleanly when the
 * publisher, an automation or Curation got there first.
 */

const ONE_HOUR_MS = 60 * 60 * 1000;
const MAX_SCHEDULE_MS = 365 * 24 * ONE_HOUR_MS;
const BEING_PUBLISHED = 'This post is being published right now, so it cannot be changed';

export const withFiles = { files: { include: { variants: true } } } as const;
export type DeviationWithFiles = Prisma.DeviationGetPayload<{ include: typeof withFiles }>;

export function parseScheduleDate(scheduledAt: unknown): Date {
  if (!scheduledAt) {
    throw new AppError(400, 'scheduledAt is required');
  }

  const date = new Date(scheduledAt as string);
  if (Number.isNaN(date.getTime())) {
    throw new AppError(400, 'scheduledAt is not a valid date');
  }
  if (date.getTime() < Date.now() + ONE_HOUR_MS) {
    throw new AppError(400, 'Scheduled time must be at least 1 hour in the future');
  }
  if (date.getTime() > Date.now() + MAX_SCHEDULE_MS) {
    throw new AppError(400, 'Cannot schedule more than 365 days in the future');
  }
  return date;
}

/** For an action by an agent: the key it used. A person's action clears it from the post. */
export interface ActedBy {
  agentKeyId?: string;
}

/** Schedule fields with a random delay of 0-5 minutes, and all tries available. */
function scheduleFields(scheduledAt: Date, { agentKeyId = null }: ActedBy) {
  const jitterSeconds = Math.floor(Math.random() * 301);
  return {
    scheduledAt,
    jitterSeconds,
    actualPublishAt: new Date(scheduledAt.getTime() + jitterSeconds * 1000),
    retryCount: 0,
    scheduledByAgentKeyId: agentKeyId,
  };
}

export function serializeDeviation(deviation: Deviation, files: DeviationWithFiles['files']) {
  return {
    ...deviation,
    // A file's publish call got no clear answer, so the artist has to say what happened
    mayBeLive: mayBeLive(files),
    files: serializeDeviationFiles(files),
    scheduledAt: deviation.scheduledAt?.toISOString() ?? null,
    actualPublishAt: deviation.actualPublishAt?.toISOString() ?? null,
    publishedAt: deviation.publishedAt?.toISOString() ?? null,
    lastRetryAt: deviation.lastRetryAt?.toISOString() ?? null,
    failedAt: deviation.failedAt?.toISOString() ?? null,
    createdAt: deviation.createdAt.toISOString(),
    updatedAt: deviation.updatedAt.toISOString(),
  };
}

/** Update a post only if it is still in the state it was read in and not publishing. */
async function updateUnlessChanged(
  deviation: DeviationWithFiles,
  data: Prisma.DeviationUncheckedUpdateManyInput,
  condition: Prisma.DeviationWhereInput = {},
  db: Prisma.TransactionClient = prisma
): Promise<Deviation> {
  const updated = await db.deviation.updateMany({
    where: {
      id: deviation.id,
      userId: deviation.userId,
      status: deviation.status,
      executionLockId: null,
      ...(deviation.status === 'draft' ? { scheduledAt: null } : {}),
      ...condition,
    },
    data: { ...data, updatedAt: new Date() },
  });
  if (updated.count === 0) {
    throw new AppError(409, 'This post changed or started publishing. Refresh and try again.');
  }
  return db.deviation.findUniqueOrThrow({ where: { id: deviation.id } });
}

function assertScheduled(deviation: DeviationWithFiles, action: string) {
  if (
    deviation.status === 'publishing' ||
    (deviation.status === 'scheduled' && deviation.executionLockId)
  ) {
    throw new AppError(409, BEING_PUBLISHED);
  }
  if (deviation.status !== 'scheduled') {
    throw new AppError(400, `Only scheduled deviations can be ${action}`);
  }
}

/** Everything that can publish a post asks this first. Only the artist's answer clears it. */
function assertNotMaybeLive(deviation: DeviationWithFiles) {
  if (mayBeLive(deviation.files)) {
    throw new AppError(409, MAY_BE_LIVE_MESSAGE);
  }
}

function assertHasFiles(deviation: DeviationWithFiles) {
  if (!deviation.files || deviation.files.length === 0) {
    throw new AppError(400, 'Deviation must have at least one file');
  }
}

/**
 * State to restore when a claimed post could not be queued. A scheduled post gets
 * its dates back, so past-due recovery still publishes it. A failed post stays failed:
 * as a draft, an automation could publish it unasked.
 */
function stateAfterQueueError(previous: DeviationWithFiles, action: string, error: unknown) {
  let reason = error instanceof Error ? error.message : 'Unknown error';
  if (isRedisUnavailable(error)) reason = 'the queue could not be reached';
  const errorMessage = `Failed to ${action}: ${reason}`;
  if (previous.status === 'scheduled') {
    return {
      status: 'scheduled' as const,
      scheduledAt: previous.scheduledAt,
      actualPublishAt: previous.actualPublishAt,
      jitterSeconds: previous.jitterSeconds,
      scheduledByAgentKeyId: previous.scheduledByAgentKeyId,
      errorMessage,
    };
  }
  if (previous.status === 'failed') return markFailed(errorMessage);
  return returnToDraft(errorMessage);
}

function queueError(error: unknown, message: string): AppError {
  return isRedisUnavailable(error) ? new ServiceUnavailableError() : new AppError(500, message);
}

export async function schedulePost(
  deviation: DeviationWithFiles,
  scheduledAt: Date,
  by: ActedBy = {}
) {
  if (deviation.status !== 'draft' && deviation.status !== 'failed') {
    throw new AppError(400, 'Only drafts and failed deviations can be scheduled');
  }
  assertNotMaybeLive(deviation);
  assertHasFiles(deviation);

  const fields = scheduleFields(scheduledAt, by);
  const updated = await updateUnlessChanged(
    deviation,
    { status: 'scheduled', ...fields },
    NO_FILE_MAY_BE_LIVE
  );

  try {
    await scheduleDeviation(
      deviation.id,
      deviation.userId,
      fields.actualPublishAt,
      deviation.uploadMode
    );
  } catch (error) {
    logFailure(`[Schedule] Failed to queue deviation ${deviation.id}:`, error);
    await prisma.deviation.update({
      where: { id: deviation.id },
      data: { ...stateAfterQueueError(deviation, 'schedule', error), updatedAt: new Date() },
    });
    throw queueError(error, 'Failed to schedule deviation. Please try again.');
  }

  return serializeDeviation(updated, deviation.files);
}

/** Somebody else changed the post after its job was removed. If it is still scheduled, queue it. */
async function restoreJob(id: string): Promise<void> {
  await afterCommit('queue a post again that could not be moved', async () => {
    const post = await prisma.deviation.findFirst({ where: { id, status: 'scheduled' } });
    if (!post?.actualPublishAt) return;
    await scheduleDeviation(post.id, post.userId, post.actualPublishAt, post.uploadMode);
  });
}

export async function reschedulePost(
  deviation: DeviationWithFiles,
  scheduledAt: Date,
  by: ActedBy = {}
) {
  assertScheduled(deviation, 'rescheduled');
  assertNotMaybeLive(deviation);

  // Remove the job before saving the new date. In the other order, a failure here
  // would leave the old job to publish at the old time.
  try {
    await cancelScheduledDeviation(deviation.id);
  } catch (error) {
    logFailure(`[Reschedule] Could not remove the job of deviation ${deviation.id}:`, error);
    if (isRedisUnavailable(error)) throw new ServiceUnavailableError();
    throw new AppError(409, 'This post could not be moved, it may be publishing. Try again.');
  }

  const fields = scheduleFields(scheduledAt, by);
  let updated: Deviation;
  try {
    // Of two moves at once one wins, and the job has its time
    updated = await updateUnlessChanged(deviation, fields, {
      ...NO_FILE_MAY_BE_LIVE,
      scheduledAt: deviation.scheduledAt,
      actualPublishAt: deviation.actualPublishAt,
    });
  } catch (error) {
    await restoreJob(deviation.id);
    throw error;
  }

  try {
    await scheduleDeviation(
      deviation.id,
      deviation.userId,
      fields.actualPublishAt,
      deviation.uploadMode
    );
  } catch (error) {
    // The new date is saved, so past-due recovery queues the post when it is due.
    logFailure(`[Reschedule] Failed to queue deviation ${deviation.id}:`, error);
  }

  return serializeDeviation(updated, deviation.files);
}

export async function cancelPost(deviation: DeviationWithFiles) {
  assertScheduled(deviation, 'canceled');

  // As a draft it would look safe to publish again
  const updated = await updateUnlessChanged(
    deviation,
    mayBeLive(deviation.files) ? markFailed(MAY_BE_LIVE_MESSAGE) : returnToDraft()
  );

  try {
    await cancelScheduledDeviation(deviation.id);
  } catch (error) {
    // Harmless: the publisher refuses a job whose post is not scheduled, and
    // scheduling the post again replaces the job.
    logFailure(`[Cancel] Could not remove the job of deviation ${deviation.id}:`, error);
  }

  return serializeDeviation(updated, deviation.files);
}

/** "Back to draft" for a failed post. From there automations can pick it up again. */
export async function returnPostToDraft(deviation: DeviationWithFiles) {
  if (deviation.status !== 'failed') {
    throw new AppError(400, 'Only failed deviations can be moved back to drafts');
  }
  assertNotMaybeLive(deviation);
  if (isFullyLive(deviation.files, deviation.uploadMode)) {
    throw new AppError(
      409,
      'This post is already live on DeviantArt, so it cannot be a draft again. Retry to finish it; nothing is sent again.'
    );
  }

  const updated = await updateUnlessChanged(deviation, returnToDraft(null), NO_FILE_MAY_BE_LIVE);
  return serializeDeviation(updated, deviation.files);
}

/** Refuse a post that cannot be published right now. */
export function assertPublishable(deviation: DeviationWithFiles) {
  if (deviation.status === 'scheduled' && deviation.executionLockId) {
    throw new AppError(409, 'This deviation is currently being published. Please wait.');
  }
  if (!['draft', 'scheduled', 'failed'].includes(deviation.status)) {
    throw new AppError(400, `Deviation cannot be published (status: ${deviation.status})`);
  }
  assertNotMaybeLive(deviation);
  assertHasFiles(deviation);
}

/**
 * The saved half of publishing now. The caller queues the job afterwards, with
 * `publishDeviationNow`. The post is dated now, so past-due recovery finds it if its job is lost.
 */
export async function claimForPublishing(
  db: Prisma.TransactionClient,
  deviation: DeviationWithFiles,
  { agentKeyId = null }: ActedBy = {}
): Promise<void> {
  assertPublishable(deviation);
  await assertNotPaused(deviation.userId, db);
  const now = new Date();
  await updateUnlessChanged(
    deviation,
    {
      status: 'publishing',
      scheduledAt: now,
      actualPublishAt: now,
      jitterSeconds: 0,
      retryCount: 0,
      scheduledByAgentKeyId: agentKeyId,
    },
    NO_FILE_MAY_BE_LIVE,
    db
  );
}

export async function publishPostNow(deviation: DeviationWithFiles) {
  await claimForPublishing(prisma, deviation);

  try {
    await publishDeviationNow(deviation.id, deviation.userId, deviation.uploadMode);
  } catch (error) {
    logFailure(`[Publish Now] Failed to queue deviation ${deviation.id}:`, error);
    // Only if the job did not reach the queue after all and start
    await prisma.deviation.updateMany({
      where: { id: deviation.id, status: 'publishing', executionLockId: null },
      data: { ...stateAfterQueueError(deviation, 'publish', error), updatedAt: new Date() },
    });
    throw queueError(error, 'Failed to queue deviation for publishing. Please try again.');
  }

  const updated = await prisma.deviation.findUniqueOrThrow({ where: { id: deviation.id } });
  return serializeDeviation(updated, deviation.files);
}

export interface BatchError {
  id: string;
  error: string;
}

/** Counts for a batch response. `errors` is left out when there are none. */
function batchOutcome(total: number, errors: BatchError[]) {
  return {
    errors: errors.length > 0 ? errors : undefined,
    summary: { total, succeeded: total - errors.length, failed: errors.length },
  };
}

/** Load the requested posts. Ids that are unknown or someone else's become errors. */
async function loadBatch(deviationIds: unknown, userId: string) {
  if (!Array.isArray(deviationIds) || deviationIds.length === 0) {
    throw new AppError(400, 'deviationIds array is required');
  }

  const ids: string[] = [...new Set(deviationIds)];
  const found = await prisma.deviation.findMany({
    where: { id: { in: ids }, userId },
    include: withFiles,
  });
  const byId = new Map(found.map((deviation) => [deviation.id, deviation]));

  const deviations: DeviationWithFiles[] = [];
  const errors: BatchError[] = [];
  for (const id of ids) {
    const deviation = byId.get(id);
    if (deviation) deviations.push(deviation);
    else errors.push({ id, error: 'Deviation not found' });
  }
  return { total: ids.length, deviations, errors };
}

/** Run an action on each post. One that is refused does not stop the others. */
export async function runBatch<T>(
  deviationIds: unknown,
  userId: string,
  action: (deviation: DeviationWithFiles) => Promise<T>
) {
  const { total, deviations, errors } = await loadBatch(deviationIds, userId);
  const results: T[] = [];

  for (const deviation of deviations) {
    try {
      results.push(await action(deviation));
    } catch (error) {
      if (!(error instanceof AppError)) {
        logFailure(`[Batch] Failed for deviation ${deviation.id}:`, error);
      }
      errors.push({
        id: deviation.id,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  return { deviations: results, ...batchOutcome(total, errors) };
}
