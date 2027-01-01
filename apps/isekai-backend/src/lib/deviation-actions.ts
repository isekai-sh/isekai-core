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
import { MAX_DAYS_AHEAD } from '@isekai/shared/api';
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
import { helperStage, WAITING_FOR_HELPER } from './post-row.js';
import { BROWSER_LEASE_MS } from './stash-copy.js';
import { assertNotPaused } from './pause.js';

/**
 * Scheduling actions on one post, shared by the single and batch routes.
 *
 * Each changes the post with one conditional update, so it fails cleanly when the
 * publisher, an automation or Curation got there first.
 */

const MAX_SCHEDULE_MS = MAX_DAYS_AHEAD * 24 * 60 * 60 * 1000;
/** So that an agent's posts do not all go out on the minute. People get the minute they chose. */
const AGENT_DELAY_SECONDS = 300;

const beingPublished = () =>
  new AppError(409, 'This post is being published right now, so it cannot be changed', {
    code: 'being_published',
  });

/** What every action needs of a post: its files and its jobs for subscribers */
export const withFiles = {
  files: { include: { variants: true } },
  subscriptionQueues: { select: { id: true, status: true, dryRun: true } },
} as const;
export type DeviationWithFiles = Prisma.DeviationGetPayload<{ include: typeof withFiles }>;

/** Any minute from now on. What agents plan must be further ahead, which their tools check. */
export function parseScheduleDate(scheduledAt: unknown): Date {
  if (!scheduledAt) {
    throw new AppError(400, 'Choose a time');
  }

  const date = new Date(scheduledAt as string);
  if (Number.isNaN(date.getTime())) {
    throw new AppError(400, 'This is not a valid time');
  }
  if (date.getTime() <= Date.now()) {
    throw new AppError(400, 'This time has passed');
  }
  if (date.getTime() > Date.now() + MAX_SCHEDULE_MS) {
    throw new AppError(400, `This is more than ${MAX_DAYS_AHEAD} days ahead`);
  }
  return date;
}

/** For an action by an agent: the key it used. A person's action clears it from the post. */
export interface ActedBy {
  agentKeyId?: string;
}

/** Schedule fields with all tries available, and without the error of an earlier one. */
function scheduleFields(scheduledAt: Date, { agentKeyId = null }: ActedBy) {
  const jitterSeconds = agentKeyId ? Math.floor(Math.random() * (AGENT_DELAY_SECONDS + 1)) : 0;
  return {
    scheduledAt,
    jitterSeconds,
    actualPublishAt: new Date(scheduledAt.getTime() + jitterSeconds * 1000),
    retryCount: 0,
    errorMessage: null,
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
    throw new AppError(409, 'This post changed or started publishing. Refresh and try again.', {
      code: 'changed',
    });
  }
  return db.deviation.findUniqueOrThrow({ where: { id: deviation.id } });
}

function assertScheduled(deviation: DeviationWithFiles, action: string) {
  if (
    deviation.status === 'publishing' ||
    (deviation.status === 'scheduled' && deviation.executionLockId)
  ) {
    throw beingPublished();
  }
  if (deviation.status !== 'scheduled') {
    throw new AppError(400, `Only scheduled posts can be ${action}`);
  }
}

/** Everything that can publish a post asks this first. Only the artist's answer clears it. */
function assertNotMaybeLive(deviation: DeviationWithFiles) {
  if (mayBeLive(deviation.files)) {
    throw new AppError(409, MAY_BE_LIVE_MESSAGE, { code: 'may_be_live' });
  }
}

/** The browser helper would send it to subscribers as well. */
function assertNotWithHelper(deviation: DeviationWithFiles) {
  if (helperStage(deviation.subscriptionQueues ?? []) === 'waiting') {
    throw new AppError(409, 'This post waits for your browser helper. Move it to Ready first.');
  }
}
const NOT_WITH_HELPER = { NOT: WAITING_FOR_HELPER } satisfies Prisma.DeviationWhereInput;

/** Jobs for subscribers that still have to be done, or that failed. */
const unfinishedJobs = ({ subscriptionQueues = [] }: DeviationWithFiles) =>
  subscriptionQueues.filter(({ status }) => !['completed', 'skipped'].includes(status));

/**
 * End the jobs for subscribers, in the transaction that sends the post another way. Otherwise a
 * retry would bring them back. Refused while the browser helper works on one.
 *
 * @returns how to put them back
 */
export async function closeHelperJobs(
  db: Prisma.TransactionClient,
  deviation: DeviationWithFiles
): Promise<() => Promise<void>> {
  const jobs = unfinishedJobs(deviation);
  if (jobs.length > 0) {
    const closed = await db.subscriptionQueue.updateMany({
      where: {
        id: { in: jobs.map(({ id }) => id) },
        OR: [
          { status: { in: ['pending', 'failed', 'needs_attention'] } },
          { status: 'processing', lockedAt: { lt: new Date(Date.now() - BROWSER_LEASE_MS) } },
        ],
      },
      data: { status: 'skipped', processingBy: null, lockedAt: null },
    });
    if (closed.count < jobs.length) {
      throw new AppError(
        409,
        'Your browser helper works on this post right now. Try again in a few minutes.'
      );
    }
  }
  return async () => {
    for (const { id, status } of jobs) {
      // Nobody works on it any more
      const before = status === 'processing' ? 'pending' : status;
      await prisma.subscriptionQueue.updateMany({ where: { id }, data: { status: before } });
    }
  };
}

/**
 * A post that failed on its way to subscribers was only to get a private copy. Whoever publishes
 * it now wants it for everyone. One that is private without subscribers stays private.
 */
function forEveryone(deviation: DeviationWithFiles) {
  return unfinishedJobs(deviation).length > 0 ? { stashOnly: false } : {};
}

function assertHasFiles(deviation: DeviationWithFiles) {
  if (!deviation.files || deviation.files.length === 0) {
    throw new AppError(400, 'This post has no image');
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
    throw new AppError(400, 'Only Ready and failed posts can be scheduled');
  }
  assertNotMaybeLive(deviation);
  assertNotWithHelper(deviation);
  assertHasFiles(deviation);

  const fields = scheduleFields(scheduledAt, by);
  const [updated, reopenJobs] = await prisma.$transaction(async (tx) => [
    await updateUnlessChanged(
      deviation,
      { status: 'scheduled', ...forEveryone(deviation), ...fields },
      { ...NO_FILE_MAY_BE_LIVE, ...NOT_WITH_HELPER },
      tx
    ),
    await closeHelperJobs(tx, deviation),
  ]);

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
    await reopenJobs();
    throw queueError(error, 'This post could not be scheduled. Try again.');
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
    throw new AppError(409, 'This post could not be moved, it may be publishing. Try again.', {
      code: 'being_published',
    });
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

/**
 * "Back to Ready" for a failed post. From there automations can pick it up again, and it no longer
 * belongs to the one that planned it before.
 */
export async function returnPostToDraft(deviation: DeviationWithFiles) {
  if (deviation.status !== 'failed') {
    throw new AppError(400, 'Only failed posts can be moved back to Ready');
  }
  assertNotMaybeLive(deviation);
  if (isFullyLive(deviation.files, deviation.uploadMode)) {
    throw new AppError(
      409,
      'This post is already live on DeviantArt, so it cannot be Ready again. Retry to finish it; nothing is sent again.'
    );
  }

  const updated = await prisma.$transaction(async (tx) => {
    await closeHelperJobs(tx, deviation);
    return updateUnlessChanged(
      deviation,
      { ...returnToDraft(null), automationId: null },
      NO_FILE_MAY_BE_LIVE,
      tx
    );
  });
  return serializeDeviation(updated, deviation.files);
}

/** Refuse a post that cannot be published right now. */
export function assertPublishable(deviation: DeviationWithFiles) {
  if (deviation.status === 'scheduled' && deviation.executionLockId) {
    throw beingPublished();
  }
  if (!['draft', 'scheduled', 'failed'].includes(deviation.status)) {
    throw new AppError(400, `This post cannot be published (status: ${deviation.status})`);
  }
  assertNotMaybeLive(deviation);
  assertNotWithHelper(deviation);
  assertHasFiles(deviation);
}

/**
 * The saved half of publishing now, in a transaction. The caller queues the job afterwards, with
 * `publishDeviationNow`. The post is dated now, so past-due recovery finds it if its job is lost.
 *
 * @returns how to put the jobs for subscribers back that this ended
 */
export async function claimForPublishing(
  db: Prisma.TransactionClient,
  deviation: DeviationWithFiles,
  { agentKeyId = null }: ActedBy = {}
): Promise<() => Promise<void>> {
  assertPublishable(deviation);
  await assertNotPaused(deviation.userId, db);
  const now = new Date();
  await updateUnlessChanged(
    deviation,
    {
      status: 'publishing',
      ...forEveryone(deviation),
      scheduledAt: now,
      actualPublishAt: now,
      jitterSeconds: 0,
      retryCount: 0,
      errorMessage: null,
      scheduledByAgentKeyId: agentKeyId,
    },
    { ...NO_FILE_MAY_BE_LIVE, ...NOT_WITH_HELPER },
    db
  );
  return closeHelperJobs(db, deviation);
}

export async function publishPostNow(deviation: DeviationWithFiles) {
  const reopenJobs = await prisma.$transaction((tx) => claimForPublishing(tx, deviation));

  try {
    await publishDeviationNow(deviation.id, deviation.userId, deviation.uploadMode);
  } catch (error) {
    logFailure(`[Publish Now] Failed to queue deviation ${deviation.id}:`, error);
    // Only if the job did not reach the queue after all and start
    const undone = await prisma.deviation.updateMany({
      where: { id: deviation.id, status: 'publishing', executionLockId: null },
      data: { ...stateAfterQueueError(deviation, 'publish', error), updatedAt: new Date() },
    });
    if (undone.count > 0) await reopenJobs();
    throw queueError(error, 'This post could not be sent. Try again.');
  }

  const updated = await prisma.deviation.findUniqueOrThrow({ where: { id: deviation.id } });
  return serializeDeviation(updated, deviation.files);
}
