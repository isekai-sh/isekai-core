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

import type { Prisma } from '@prisma/client';
import { NO_FILE_MAY_BE_LIVE, NO_FILE_WAS_PUBLISHED } from '../publisher/file-state.js';

/**
 * The drafts an automation may take. The publisher picks from them and the API counts them, so
 * "enough drafts" in the app means what the publisher will find. All automations of an account
 * share the same drafts.
 */

const TAKEN = { status: { in: ['pending' as const, 'processing' as const, 'completed' as const] } };

/** Drafts that have not been sent anywhere yet. */
export function freshDrafts(
  userId: string,
  kind: 'publishing' | 'subscription'
): Prisma.DeviationWhereInput {
  const isSubscription = kind === 'subscription';
  const sendable = isSubscription ? NO_FILE_WAS_PUBLISHED : NO_FILE_MAY_BE_LIVE;
  return {
    userId,
    status: 'draft',
    scheduledAt: null,
    stashItemId: null,
    files: { some: {}, ...sendable.files },
    ...(isSubscription ? { subscriptionQueues: { none: TAKEN } } : {}),
  };
}

export interface SubscriptionTarget {
  userId: string;
  tierName: string;
  /** In canonical order */
  tierNames: string[];
}

/** Drafts on Sta.sh without a job of this kind for these tiers, or any job for other tiers. */
function stagedWithoutJob(
  { userId, tierName, tierNames }: SubscriptionTarget,
  dryRun: boolean,
  also: Prisma.DeviationWhereInput[] = []
): Prisma.DeviationWhereInput {
  const sameTarget = { targetTierName: tierName, targetTierNames: { equals: tierNames } };
  return {
    userId,
    status: 'draft',
    stashItemId: { not: null },
    ...NO_FILE_WAS_PUBLISHED,
    AND: [
      { subscriptionQueues: { none: { ...sameTarget, dryRun, ...TAKEN } } },
      { subscriptionQueues: { none: { targetTierName: { not: tierName }, ...TAKEN } } },
      ...also,
    ],
  };
}

/** Drafts on Sta.sh that are ready for a job. A live one needs a completed dry run first. */
export function stagedDrafts(
  target: SubscriptionTarget,
  dryRun: boolean
): Prisma.DeviationWhereInput {
  if (dryRun) return stagedWithoutJob(target, true);
  const wasChecked = {
    targetTierName: target.tierName,
    targetTierNames: { equals: target.tierNames },
    dryRun: true,
    status: 'completed' as const,
  };
  return stagedWithoutJob(target, false, [{ subscriptionQueues: { some: wasChecked } }]);
}

/** Drafts on Sta.sh that a live automation still has to check with a dry run. */
export function uncheckedDrafts(target: SubscriptionTarget): Prisma.DeviationWhereInput {
  return stagedWithoutJob(target, true);
}
