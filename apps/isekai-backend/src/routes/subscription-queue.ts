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
  canonicalizeSubscriptionTierNames,
  makeSubscriptionIdempotencyKey,
  NO_FILE_WAS_PUBLISHED,
  sameSubscriptionTierSet,
  stashUploadTitle,
} from '@isekai/shared';
import { prisma } from '../db/index.js';
import type { Prisma } from '../db/index.js';
import { AppError } from '../middleware/error.js';
import { publishDeviationNow } from '../queues/deviation-publisher.js';

const router = Router();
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

const tierNameSchema = z.string().trim().min(1).max(100);

const fillSchema = z.object({
  targetTierName: tierNameSchema,
  targetTierId: z.string().trim().min(1).max(200).optional(),
  targetTierNames: z.array(tierNameSchema).min(1).max(10).optional(),
  quantity: z.number().int().min(1).max(50),
  selectionMethod: z.enum(['random', 'fifo', 'lifo']).default('fifo'),
  dryRun: z.boolean().default(true),
});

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

function makeIdempotencyKey(
  deviationId: string,
  targetTierId: string | undefined,
  targetTierName: string,
  targetTierNames: readonly string[],
  dryRun: boolean
): string {
  return makeSubscriptionIdempotencyKey({
    deviationId,
    targetTierId,
    primaryTierName: targetTierName,
    targetTierNames,
    dryRun,
  });
}

function resolveTargetTierNames(primaryTierName: string, targetTierNames?: string[]): string[] {
  try {
    return canonicalizeSubscriptionTierNames(
      targetTierNames?.length ? targetTierNames : [primaryTierName],
      primaryTierName
    );
  } catch (error) {
    throw new AppError(400, error instanceof Error ? error.message : 'Invalid subscription tiers');
  }
}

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

function shuffle<T>(values: T[]): T[] {
  const result = [...values];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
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

// Select Core drafts, prepare fresh ones in Sta.sh, and create deterministic
// browser jobs that remain unclaimable until their stash item ID is known.
router.post('/fill', async (req, res) => {
  const user = req.user!;
  const input = fillSchema.parse(req.body);
  const targetTierNames = resolveTargetTierNames(input.targetTierName, input.targetTierNames);
  const requiresMultiTier = targetTierNames.length > 1;
  const activeStatuses = ['pending', 'processing', 'completed'] as const;
  const alreadyQueuedFilter = {
    targetTierName: input.targetTierName,
    targetTierNames: { equals: targetTierNames },
    dryRun: input.dryRun,
    status: { in: [...activeStatuses] },
  };
  const readyWhere: Prisma.DeviationWhereInput = {
    userId: user.id,
    status: 'draft',
    stashItemId: { not: null },
    ...NO_FILE_WAS_PUBLISHED,
    AND: [
      { subscriptionQueues: { none: alreadyQueuedFilter } },
      ...(input.dryRun
        ? []
        : [
            {
              subscriptionQueues: {
                some: {
                  targetTierName: input.targetTierName,
                  targetTierNames: { equals: targetTierNames },
                  dryRun: true,
                  status: 'completed' as const,
                },
              },
            },
          ]),
    ],
  };

  const readyCandidates = await prisma.deviation.findMany({
    where: readyWhere,
    orderBy:
      input.selectionMethod === 'lifo'
        ? { stashedAt: 'desc' }
        : input.selectionMethod === 'fifo'
          ? { stashedAt: 'asc' }
          : { createdAt: 'asc' },
    take: input.selectionMethod === 'random' ? 1000 : input.quantity * 3,
    select: { id: true },
  });
  const orderedReady =
    input.selectionMethod === 'random' ? shuffle(readyCandidates) : readyCandidates;
  const selectedReady = orderedReady.slice(0, input.quantity);

  let created = 0;
  let freshAvailable = 0;
  for (const deviation of selectedReady) {
    const result = await prisma.subscriptionQueue.createMany({
      data: [
        {
          userId: user.id,
          deviationId: deviation.id,
          targetTierId: input.targetTierId,
          targetTierName: input.targetTierName,
          targetTierNames,
          requiresMultiTier,
          dryRun: input.dryRun,
          idempotencyKey: makeIdempotencyKey(
            deviation.id,
            input.targetTierId,
            input.targetTierName,
            targetTierNames,
            input.dryRun
          ),
        },
      ],
      skipDuplicates: true,
    });
    created += result.count;
  }

  // Dry-run jobs may start with an ordinary Core draft. Stage it for Sta.sh
  // first; the browser claim endpoint will keep the queue item pending until
  // the publisher stores the exact stash item ID.
  if (input.dryRun && created < input.quantity) {
    const freshWhere: Prisma.DeviationWhereInput = {
      userId: user.id,
      status: 'draft',
      scheduledAt: null,
      stashItemId: null,
      files: { some: {}, ...NO_FILE_WAS_PUBLISHED.files },
      subscriptionQueues: { none: alreadyQueuedFilter },
    };
    const freshCandidates = await prisma.deviation.findMany({
      where: freshWhere,
      orderBy: input.selectionMethod === 'lifo' ? { createdAt: 'desc' } : { createdAt: 'asc' },
      take: input.selectionMethod === 'random' ? 1000 : (input.quantity - created) * 3,
      select: { id: true, uploadMode: true },
    });
    freshAvailable = freshCandidates.length;
    const orderedFresh =
      input.selectionMethod === 'random' ? shuffle(freshCandidates) : freshCandidates;

    for (const deviation of orderedFresh) {
      if (created >= input.quantity) break;
      const now = new Date();
      const staged = await prisma.$transaction(async (tx) => {
        const locked = await tx.deviation.updateMany({
          where: {
            id: deviation.id,
            userId: user.id,
            status: 'draft',
            scheduledAt: null,
            stashItemId: null,
            ...NO_FILE_WAS_PUBLISHED,
          },
          data: {
            status: 'scheduled',
            stashOnly: true,
            scheduledAt: now,
            actualPublishAt: now,
            retryCount: 0,
            executionVersion: { increment: 1 },
          },
        });
        if (locked.count === 0) return false;

        await tx.subscriptionQueue.create({
          data: {
            userId: user.id,
            deviationId: deviation.id,
            targetTierId: input.targetTierId,
            targetTierName: input.targetTierName,
            targetTierNames,
            requiresMultiTier,
            dryRun: true,
            idempotencyKey: makeIdempotencyKey(
              deviation.id,
              input.targetTierId,
              input.targetTierName,
              targetTierNames,
              true
            ),
          },
        });
        return true;
      });

      if (!staged) continue;
      created++;
      try {
        await publishDeviationNow(deviation.id, user.id, deviation.uploadMode);
      } catch (error) {
        // Past-due recovery sees the persisted scheduled row and retries the
        // Redis enqueue without duplicating the local draft.
        console.error(`Failed to enqueue Sta.sh preparation for ${deviation.id}:`, error);
      }
    }
  }

  res.status(201).json({
    created,
    requested: input.quantity,
    available: readyCandidates.length + freshAvailable,
    dryRun: input.dryRun,
    message:
      created > 0
        ? `${created} draft(s) queued for ${input.dryRun ? 'Sta.sh preparation and dry-run inspection' : 'subscriber submission'}.`
        : input.dryRun
          ? 'No eligible drafts were available.'
          : 'No dry-run-verified Sta.sh drafts were available.',
  });
});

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

  for (let attempt = 0; attempt < 3; attempt++) {
    const candidate = await prisma.subscriptionQueue.findFirst({
      where: {
        userId: user.id,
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

  const promotionAutomation =
    item.dryRun && item.automationId
      ? await prisma.automation.findFirst({
          where: {
            id: item.automationId,
            userId: user.id,
            kind: 'subscription',
            enabled: true,
            subscriptionDryRun: false,
            subscriptionTierName: item.targetTierName,
            subscriptionTargetTierNames: { equals: item.targetTierNames },
          },
          select: {
            id: true,
            subscriptionTierId: true,
            subscriptionTierName: true,
            subscriptionTargetTierNames: true,
          },
        })
      : null;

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
    } else if (promotionAutomation?.subscriptionTierName) {
      await tx.subscriptionQueue.createMany({
        data: [
          {
            userId: user.id,
            deviationId: item.deviationId,
            automationId: promotionAutomation.id,
            targetTierId: promotionAutomation.subscriptionTierId,
            targetTierName: item.targetTierName,
            targetTierNames: item.targetTierNames,
            requiresMultiTier: item.requiresMultiTier,
            dryRun: false,
            idempotencyKey: makeIdempotencyKey(
              item.deviationId,
              promotionAutomation.subscriptionTierId ?? undefined,
              item.targetTierName,
              item.targetTierNames,
              false
            ),
          },
        ],
        skipDuplicates: true,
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
      ...(input.errorDetails ? { errorDetails: input.errorDetails as Prisma.InputJsonValue } : {}),
      screenshotKey: input.screenshotKey,
    },
  });
  if (failed.count === 0) throw new AppError(409, 'Subscription job lease was lost');

  res.json({ willRetry, needsAttention: input.needsAttention });
});

router.post('/:id/retry', async (req, res) => {
  const user = req.user!;
  const item = await prisma.subscriptionQueue.findFirst({
    where: { id: req.params.id, userId: user.id },
  });
  if (!item) throw new AppError(404, 'Subscription queue item not found');
  if (!['failed', 'needs_attention'].includes(item.status)) {
    throw new AppError(409, 'Only failed or attention-required jobs can be retried');
  }

  const updated = await prisma.subscriptionQueue.update({
    where: { id: item.id },
    data: {
      status: 'pending',
      attempts: 0,
      processingBy: null,
      lockedAt: null,
      errorMessage: null,
      errorDetails: undefined,
    },
  });
  res.json(updated);
});

export { router as subscriptionQueueRouter };
