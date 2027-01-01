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

import type { Automation, Prisma } from '@prisma/client';
import { NO_FILE_MAY_BE_LIVE, NO_FILE_WAS_PUBLISHED } from '../publisher/file-state.js';
import { canonicalizeSubscriptionTierNames } from '../subscriptions/tiers.js';

/**
 * Which images an automation takes, and in which order.
 *
 * The publisher takes images in this order and the forecast names them in this order, so what the
 * app says will go out is what goes out. All automations of an account share the same images.
 */

/** Automations whose times have come in the same minute run in this order. */
export const AUTOMATION_ORDER = [
  { sortOrder: 'asc' },
  { createdAt: 'asc' },
  { id: 'asc' },
] satisfies Prisma.AutomationOrderByWithRelationInput[];

/** And so do the times of one automation. */
export const RULE_ORDER = [
  { priority: 'asc' },
  { id: 'asc' },
] satisfies Prisma.AutomationScheduleRuleOrderByWithRelationInput[];

/** What decides which images an automation takes. */
export type Taker = Pick<
  Automation,
  | 'userId'
  | 'kind'
  | 'draftSelectionMethod'
  | 'subscriptionTierName'
  | 'subscriptionTargetTierNames'
>;

/**
 * Where an image comes from, in the order they are used. For subscribers, private copies go first:
 * `send` has passed its check for the same tiers, `check` still needs one. `fresh` has not
 * been sent anywhere. Automations for everyone only take fresh ones.
 */
export type ImageSource = 'send' | 'check' | 'fresh';

export function imageSources({ kind }: Pick<Taker, 'kind'>): ImageSource[] {
  return kind === 'subscription' ? ['send', 'check', 'fresh'] : ['fresh'];
}

/** The tiers of an automation for subscribers, in the one order they are saved in. */
export function targetTiers(taker: Taker): { tierName: string; tierNames: string[] } {
  const tierName = taker.subscriptionTierName;
  if (!tierName) throw new Error('This automation has no subscriber tier');
  const names = taker.subscriptionTargetTierNames;
  return {
    tierName,
    tierNames: canonicalizeSubscriptionTierNames(names?.length ? names : [tierName], tierName),
  };
}

/**
 * Images with these jobs are spoken for, whatever the automation. One that failed waits for the
 * artist. Taking it again would fail again and keep the next image from going out.
 */
const SPOKEN_FOR: Prisma.SubscriptionQueueWhereInput = {
  OR: [
    { status: { in: ['pending', 'processing', 'failed', 'needs_attention'] } },
    { status: 'completed', dryRun: false },
  ],
};

/** The images of one source that an automation may take. */
export function imagesFrom(source: ImageSource, taker: Taker): Prisma.DeviationWhereInput {
  const ready: Prisma.DeviationWhereInput = {
    userId: taker.userId,
    status: 'draft',
    scheduledAt: null,
    executionLockId: null,
  };
  if (source === 'fresh') {
    const sendable = taker.kind === 'subscription' ? NO_FILE_WAS_PUBLISHED : NO_FILE_MAY_BE_LIVE;
    return {
      ...ready,
      stashItemId: null,
      files: { some: {}, ...sendable.files },
      subscriptionQueues: { none: SPOKEN_FOR },
    };
  }

  const { tierName, tierNames } = targetTiers(taker);
  const passed: Prisma.SubscriptionQueueWhereInput = {
    targetTierName: tierName,
    targetTierNames: { equals: tierNames },
    dryRun: true,
    status: 'completed',
  };
  return {
    ...ready,
    stashItemId: { not: null },
    ...NO_FILE_WAS_PUBLISHED,
    AND: [
      { subscriptionQueues: { none: SPOKEN_FOR } },
      { subscriptionQueues: source === 'send' ? { some: passed } : { none: passed } },
    ],
  };
}

/** Images that somebody has looked at, or that came before there was a place to look at them. */
export function lookedAt(isLookedAt: boolean): Prisma.DeviationWhereInput {
  const skippedReview = { curationStatus: null, ingestSource: 'direct_to_draft' as const };
  if (!isLookedAt) {
    return { OR: [{ curationStatus: 'uncurated' }, { ...skippedReview, curatedAt: null }] };
  }
  return {
    OR: [
      { curationStatus: 'curated' },
      { curationStatus: null, curatedAt: { not: null } },
      { curationStatus: null, ingestSource: null },
      { curationStatus: null, ingestSource: { not: 'direct_to_draft' } },
    ],
  };
}

export interface Candidate {
  id: string;
  source: ImageSource;
  isLookedAt: boolean;
  createdAt: Date;
}

/**
 * The images an automation would take now, in order: by source, then those somebody has looked at,
 * then by age with the id to settle ties. At random, it is every image, not shuffled yet.
 *
 * @param take enough for the run. Left out: all
 */
export async function candidates(
  db: Prisma.TransactionClient,
  taker: Taker,
  take = Infinity
): Promise<Candidate[]> {
  const direction = taker.draftSelectionMethod === 'lifo' ? 'desc' : 'asc';
  const limit = taker.draftSelectionMethod === 'random' ? Infinity : take;
  const found: Candidate[] = [];
  for (const source of imageSources(taker)) {
    for (const isLookedAt of [true, false]) {
      const missing = limit - found.length;
      if (missing <= 0) return found;
      const images = await db.deviation.findMany({
        where: { AND: [imagesFrom(source, taker), lookedAt(isLookedAt)] },
        orderBy: [{ createdAt: direction }, { id: direction }],
        ...(missing === Infinity ? {} : { take: missing }),
        select: { id: true, createdAt: true },
      });
      found.push(...images.map((image) => ({ ...image, source, isLookedAt })));
    }
  }
  return found;
}

/** Candidates of the same source that were looked at, or were not, are used up together. */
export function isSameGroup(a: Candidate, b: Candidate): boolean {
  return a.source === b.source && a.isLookedAt === b.isLookedAt;
}

/** Random order within each group: also at random, what somebody has looked at goes first. */
export function shuffleCandidates(ordered: Candidate[]): Candidate[] {
  const result = [...ordered];
  let start = 0;
  while (start < result.length) {
    let end = start;
    while (end < result.length && isSameGroup(result[start], result[end])) end++;
    for (let i = end - 1; i > start; i--) {
      const j = start + Math.floor(Math.random() * (i - start + 1));
      [result[i], result[j]] = [result[j], result[i]];
    }
    start = end;
  }
  return result;
}
