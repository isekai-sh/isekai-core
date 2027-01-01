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

import { Prisma, type AutomationRunReason } from '@prisma/client';

/**
 * Jobs of the browser helper for subscribers.
 *
 * An image takes two steps: a check (`dryRun`) that the right tiers can be chosen, and then the
 * submission, which passing the check creates. An image has at most one job per step and tiers, so
 * a job that is needed again is reset, never added a second time.
 */

/** The helper has not done them yet. */
export const OPEN_JOB = {
  status: { in: ['pending', 'processing'] },
} satisfies Prisma.SubscriptionQueueWhereInput;

/** They wait for the artist. */
export const STOPPED_JOB = {
  status: { in: ['failed', 'needs_attention'] },
} satisfies Prisma.SubscriptionQueueWhereInput;

/** As if it had just been created. */
export const RESET_JOB = {
  status: 'pending',
  attempts: 0,
  processingBy: null,
  lockedAt: null,
  completedAt: null,
  errorMessage: null,
  errorDetails: Prisma.DbNull,
  result: Prisma.DbNull,
  screenshotKey: null,
} satisfies Prisma.SubscriptionQueueUncheckedUpdateManyInput;

/** Add a job, or start the one the image has had for the same step and tiers again. */
export async function queueForSubscribers(
  tx: Prisma.TransactionClient,
  job: Prisma.SubscriptionQueueUncheckedCreateInput
): Promise<void> {
  const added = await tx.subscriptionQueue.createMany({ data: [job], skipDuplicates: true });
  if (added.count > 0) return;
  await tx.subscriptionQueue.updateMany({
    // A submission that went through is never repeated, and a running one is left alone
    where: {
      idempotencyKey: job.idempotencyKey,
      NOT: [{ status: 'completed', dryRun: false }, OPEN_JOB],
    },
    data: { ...RESET_JOB, automationId: job.automationId ?? null },
  });
}

/** Reasons that only say that a run is not finished. */
export const WAITS_FOR_HELPER: AutomationRunReason[] = ['helper_silent', 'waiting_for_check'];

/** The helper has sent an image, so its run no longer waits for the helper. */
export async function clearWaitingReason(
  tx: Prisma.TransactionClient,
  deviationId: string
): Promise<void> {
  await tx.automationExecutionLog.updateMany({
    where: {
      posts: { some: { id: deviationId } },
      outcome: 'done',
      reasonCode: { in: WAITS_FOR_HELPER },
    },
    data: { reasonCode: null, errorMessage: null },
  });
}
