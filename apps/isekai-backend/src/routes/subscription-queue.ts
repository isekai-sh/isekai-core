/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 */

import { Router } from 'express';
import { z } from 'zod';
import {
  SUBSCRIPTION_MULTI_TIER_CAPABILITY,
  clearWaitingReason,
  makeSubscriptionIdempotencyKey,
  NO_FILE_WAS_PUBLISHED,
  NOT_PAUSED,
  queueForSubscribers,
  sameSubscriptionTierSet,
  stashUploadTitle,
} from '@isekai/shared';
import { prisma } from '../db/index.js';
import type { Prisma } from '../db/index.js';
import { noteHelperSeen } from '../lib/helper-state.js';
import { logger } from '../lib/logger.js';
import { detailsToSave, isSentWhenChecked } from '../lib/subscriber-jobs.js';
import { AppError } from '../middleware/error.js';

const router = Router();

router.use(async (req, _res, next) => {
  if (req.apiKeyAuth) {
    await noteHelperSeen(req.apiKeyAuth.userId).catch((error) =>
      logger.error('Could not save when the browser helper was seen', { error: String(error) })
    );
  }
  next();
});

const LOCK_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 3;
/** Drafts whose Sta.sh item is there to submit: uploaded after the last edit, not published. */
const CURRENT_STASH_COPY: Prisma.DeviationWhereInput = {
  status: 'draft',
  stashItemId: { not: null },
  AND: [NO_FILE_WAS_PUBLISHED, { files: { none: { stashOutdated: true } } }],
};

/** An edit sends the dry run back to pending. Until it passes again, nothing goes live. */
const DRY_RUN_IS_DONE: Prisma.DeviationWhereInput = {
  OR: [
    { subscriptionQueues: { none: { dryRun: true } } },
    {
      AND: [
        { subscriptionQueues: { some: { dryRun: true, status: 'completed' } } },
        {
          subscriptionQueues: { none: { dryRun: true, status: { in: ['pending', 'processing'] } } },
        },
      ],
    },
  ],
};

const clientSchema = z.object({
  clientId: z.string().trim().min(1).max(200),
});
const nextClientSchema = clientSchema.extend({
  capabilities: z.string().max(1000).optional(),
});

const completionSchema = clientSchema.extend({
  result: z.record(z.string(), z.unknown()).optional(),
  screenshotKey: z.string().max(500).optional(),
});

const failureSchema = clientSchema.extend({
  errorMessage: z.string().min(1).max(2000),
  errorDetails: z.record(z.string(), z.unknown()).optional(),
  screenshotKey: z.string().max(500).optional(),
  needsAttention: z.boolean().default(false),
});

function reportedTierNames(
  result: Prisma.JsonValue | undefined,
  singletonName: string
): string[] | null {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return null;
  const record = result as Record<string, unknown>;
  if (
    Array.isArray(record.selectedTierNames) &&
    record.selectedTierNames.every((name) => typeof name === 'string')
  ) {
    return record.selectedTierNames as string[];
  }
  return record.targetTierName === singletonName ? [singletonName] : null;
}

function makeStashUrl(stashItemId: string | null | undefined): string | undefined {
  if (!stashItemId || !/^\d+$/.test(stashItemId)) return undefined;
  return `https://www.deviantart.com/stash/0${BigInt(stashItemId).toString(36)}`;
}

function serializeJob(item: any, verifiedStashUrl?: string) {
  const primaryFile = item.deviation.files?.[0];
  const thumbnail = primaryFile?.variants?.find(
    (variant: { width: number }) => variant.width === 400
  );
  const targetTierNames = item.targetTierNames?.length
    ? item.targetTierNames
    : [item.targetTierName];

  return {
    type: 'subscription_tier' as const,
    id: item.id,
    attempts: item.attempts,
    dryRun: item.dryRun,
    expectedUsername: item.user.username,
    targetTier: {
      id: item.targetTierId,
      name: item.targetTierName,
    },
    targetTiers: targetTierNames.map((name: string) => ({ name })),
    deviation: {
      id: item.deviation.id,
      // Match the title accepted by DeviantArt's Sta.sh endpoint.
      title: stashUploadTitle(item.deviation.title),
      stashItemId: item.deviation.stashItemId,
      verifiedStashUrl,
      thumbnailUrl: thumbnail?.storageUrl ?? primaryFile?.storageUrl,
    },
    createdAt: item.createdAt.toISOString(),
  };
}

const jobInclude = {
  user: { select: { username: true } },
  deviation: {
    include: {
      files: {
        orderBy: { sortOrder: 'asc' as const },
        take: 1,
        include: { variants: true },
      },
    },
  },
};

router.get('/', async (req, res) => {
  const user = req.user!;
  const query = z
    .object({
      status: z
        .enum(['pending', 'processing', 'completed', 'failed', 'needs_attention', 'skipped'])
        .optional(),
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(50),
    })
    .parse(req.query);

  const where = { userId: user.id, ...(query.status ? { status: query.status } : {}) };
  const [items, total] = await Promise.all([
    prisma.subscriptionQueue.findMany({
      where,
      include: jobInclude,
      orderBy: { createdAt: 'desc' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.subscriptionQueue.count({ where }),
  ]);

  res.json({
    items: items.map((item) => ({
      ...serializeJob(item),
      status: item.status,
      completedAt: item.completedAt?.toISOString() ?? null,
      errorMessage: item.errorMessage,
      result: item.result,
    })),
    total,
    page: query.page,
    limit: query.limit,
  });
});

/** Jobs that the helper cannot finish say why, instead of waiting for ever without a word. */
async function explainStuckJobs(
  userId: string,
  supportsMultiTier: boolean,
  staleBefore: Date
): Promise<void> {
  const givenUp = {
    userId,
    status: 'processing' as const,
    lockedAt: { lt: staleBefore },
    attempts: { gte: MAX_ATTEMPTS },
  };
  const ended = { processingBy: null, lockedAt: null };
  await prisma.subscriptionQueue.updateMany({
    where: { ...givenUp, dryRun: true },
    data: {
      ...ended,
      status: 'failed',
      errorMessage: `The browser helper stopped ${MAX_ATTEMPTS} times while it checked this image.`,
    },
  });
  await prisma.subscriptionQueue.updateMany({
    where: { ...givenUp, dryRun: false },
    data: {
      ...ended,
      status: 'needs_attention',
      errorMessage: `The browser helper stopped ${MAX_ATTEMPTS} times while it sent this image. Look on DeviantArt whether subscribers have it before you try again.`,
    },
  });
  if (!supportsMultiTier) {
    await prisma.subscriptionQueue.updateMany({
      where: { userId, status: 'pending', requiresMultiTier: true, errorMessage: null },
      data: {
        errorMessage:
          'This is for several tiers, which needs a newer version of the browser helper.',
      },
    });
  }
}

// Claim one job for the API key's DeviantArt account. Conditional update keeps
// two browser profiles from claiming the same item concurrently.
router.get('/next', async (req, res) => {
  const user = req.user!;
  const { clientId, capabilities } = nextClientSchema.parse(req.query);
  const supportsMultiTier = new Set(
    (capabilities ?? '')
      .split(',')
      .map((capability) => capability.trim())
      .filter(Boolean)
  ).has(SUBSCRIPTION_MULTI_TIER_CAPABILITY);
  const staleBefore = new Date(Date.now() - LOCK_TIMEOUT_MS);
  await explainStuckJobs(user.id, supportsMultiTier, staleBefore);

  for (let attempt = 0; attempt < 3; attempt++) {
    const candidate = await prisma.subscriptionQueue.findFirst({
      where: {
        userId: user.id,
        user: NOT_PAUSED,
        ...(supportsMultiTier ? {} : { requiresMultiTier: false }),
        AND: [
          { deviation: CURRENT_STASH_COPY },
          { OR: [{ dryRun: true }, { deviation: DRY_RUN_IS_DONE }] },
        ],
        OR: [{ status: 'pending' }, { status: 'processing', lockedAt: { lt: staleBefore } }],
      },
      // Sta.sh only renders a bounded window of rows. Prefer the most recently
      // uploaded item so the browser can match it before newer uploads push it
      // out of the visible list.
      orderBy: [{ deviation: { stashedAt: 'desc' } }, { createdAt: 'asc' }],
      select: { id: true },
    });

    if (!candidate) {
      return res.json({ item: null, message: 'Queue empty' });
    }

    const claimed = await prisma.subscriptionQueue.updateMany({
      where: {
        id: candidate.id,
        userId: user.id,
        user: NOT_PAUSED,
        deviation: CURRENT_STASH_COPY,
        OR: [{ status: 'pending' }, { status: 'processing', lockedAt: { lt: staleBefore } }],
      },
      data: {
        status: 'processing',
        processingBy: clientId,
        lockedAt: new Date(),
        lastAttemptAt: new Date(),
        attempts: { increment: 1 },
        errorMessage: null,
        errorDetails: undefined,
      },
    });

    if (claimed.count === 0) continue;

    const item = await prisma.subscriptionQueue.findUnique({
      where: { id: candidate.id },
      include: jobInclude,
    });
    if (!item) continue;

    const verifiedDryRun = item.dryRun
      ? null
      : await prisma.subscriptionQueue.findFirst({
          where: {
            userId: user.id,
            deviationId: item.deviationId,
            targetTierName: item.targetTierName,
            targetTierNames: { equals: item.targetTierNames },
            dryRun: true,
            status: 'completed',
          },
          orderBy: { completedAt: 'desc' },
          select: { result: true },
        });
    const verifiedResult = verifiedDryRun?.result;
    const verifiedStashUrl =
      verifiedResult &&
      typeof verifiedResult === 'object' &&
      !Array.isArray(verifiedResult) &&
      typeof (verifiedResult as Record<string, unknown>).stashUrl === 'string'
        ? ((verifiedResult as Record<string, unknown>).stashUrl as string)
        : !item.dryRun
          ? makeStashUrl(item.deviation.stashItemId)
          : undefined;

    return res.json({ item: serializeJob(item, verifiedStashUrl) });
  }

  res.json({ item: null, message: 'Queue claim contention' });
});

router.post('/:id/heartbeat', async (req, res) => {
  const user = req.user!;
  const { clientId } = clientSchema.parse(req.body);
  const updated = await prisma.subscriptionQueue.updateMany({
    where: { id: req.params.id, userId: user.id, status: 'processing', processingBy: clientId },
    data: { lockedAt: new Date() },
  });

  if (updated.count === 0) throw new AppError(409, 'Subscription job lease is no longer owned');
  res.status(204).send();
});

/** Whether the automation is on and for the same tiers. Their order does not matter. */
async function isStillWanted(
  userId: string,
  automationId: string,
  job: { targetTierName: string; targetTierNames: string[] }
): Promise<boolean> {
  const automation = await prisma.automation.findFirst({
    where: {
      id: automationId,
      userId,
      kind: 'subscription',
      enabled: true,
      subscriptionTierName: job.targetTierName,
    },
    select: { subscriptionTargetTierNames: true },
  });
  return (
    automation !== null &&
    sameSubscriptionTierSet(automation.subscriptionTargetTierNames, job.targetTierNames)
  );
}

router.post('/:id/complete', async (req, res) => {
  const user = req.user!;
  const input = completionSchema.parse(req.body);

  const item = await prisma.subscriptionQueue.findFirst({
    where: { id: req.params.id, userId: user.id },
  });
  if (!item) throw new AppError(404, 'Subscription queue item not found');
  if (item.status !== 'processing' || item.processingBy !== input.clientId) {
    throw new AppError(409, 'Subscription job lease is no longer owned');
  }

  const selectedTierNames = reportedTierNames(
    input.result as Prisma.JsonValue | undefined,
    item.targetTierName
  );
  if (!selectedTierNames || !sameSubscriptionTierSet(selectedTierNames, item.targetTierNames)) {
    throw new AppError(422, 'Subscription completion did not verify the exact target tier set');
  }
  if (!item.dryRun) {
    const result = input.result as Record<string, unknown> | undefined;
    if (result?.submitted !== true || result?.leftStash !== true) {
      throw new AppError(422, 'Live subscription completion requires submission evidence');
    }
  }

  // A check leads to the submission unless the automation was switched off or changed since. Then
  // the image is Ready again, with its private copy.
  const isWanted =
    item.dryRun &&
    (isSentWhenChecked(item) ||
      (item.automationId !== null && (await isStillWanted(user.id, item.automationId, item))));

  await prisma.$transaction(async (tx) => {
    const completed = await tx.subscriptionQueue.updateMany({
      where: {
        id: item.id,
        userId: user.id,
        status: 'processing',
        processingBy: input.clientId,
      },
      data: {
        status: 'completed',
        completedAt: new Date(),
        processingBy: null,
        lockedAt: null,
        errorMessage: null,
        errorDetails: undefined,
        ...(input.result ? { result: input.result as Prisma.InputJsonValue } : {}),
        screenshotKey: input.screenshotKey,
      },
    });
    if (completed.count === 0) throw new AppError(409, 'Subscription job lease was lost');

    if (!item.dryRun) {
      const submitted = await tx.deviation.update({
        where: { id: item.deviationId },
        data: {
          status: 'published',
          publishedAt: new Date(),
          errorMessage: null,
          postCountIncremented: true,
        },
      });
      // Its Sta.sh item is used up
      await tx.deviationFile.updateMany({
        where: { deviationId: item.deviationId, stashItemId: submitted.stashItemId },
        data: { publishState: 'published' },
      });
      await clearWaitingReason(tx, item.deviationId);
    } else if (isWanted) {
      await queueForSubscribers(tx, {
        userId: user.id,
        deviationId: item.deviationId,
        automationId: item.automationId,
        targetTierId: item.targetTierId,
        targetTierName: item.targetTierName,
        targetTierNames: item.targetTierNames,
        requiresMultiTier: item.requiresMultiTier,
        dryRun: false,
        idempotencyKey: makeSubscriptionIdempotencyKey({
          deviationId: item.deviationId,
          targetTierId: item.targetTierId,
          primaryTierName: item.targetTierName,
          targetTierNames: item.targetTierNames,
          dryRun: false,
        }),
      });
    }
  });

  res.status(204).send();
});

router.post('/:id/fail', async (req, res) => {
  const user = req.user!;
  const input = failureSchema.parse(req.body);
  const item = await prisma.subscriptionQueue.findFirst({
    where: { id: req.params.id, userId: user.id },
  });
  if (!item) throw new AppError(404, 'Subscription queue item not found');
  if (item.status !== 'processing' || item.processingBy !== input.clientId) {
    throw new AppError(409, 'Subscription job lease is no longer owned');
  }

  const willRetry = !input.needsAttention && item.attempts < MAX_ATTEMPTS;
  const failed = await prisma.subscriptionQueue.updateMany({
    where: {
      id: item.id,
      userId: user.id,
      status: 'processing',
      processingBy: input.clientId,
      lockedAt: item.lockedAt,
    },
    data: {
      status: input.needsAttention ? 'needs_attention' : willRetry ? 'pending' : 'failed',
      processingBy: null,
      lockedAt: null,
      errorMessage: input.errorMessage,
      ...(input.errorDetails ? { errorDetails: detailsToSave(item, input.errorDetails) } : {}),
      screenshotKey: input.screenshotKey,
    },
  });
  if (failed.count === 0) throw new AppError(409, 'Subscription job lease was lost');

  res.json({ willRetry, needsAttention: input.needsAttention });
});

export { router as subscriptionQueueRouter };
