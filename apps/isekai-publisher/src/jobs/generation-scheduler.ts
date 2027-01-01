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
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 */

import { randomUUID } from 'node:crypto';
import * as dateFnsTz from 'date-fns-tz';
import { createOutageLog, logFailure } from '@isekai/shared/service';
import { prisma } from '../db/index.js';
import type { GenerationRecipe, Prisma } from '../db/index.js';
import { readComfyHistoryOutcome } from '../lib/comfy-history.js';
import { queueGenerationRun } from '../queues/generation.js';
import { runAfterStart, runEvery } from './background.js';

export { readComfyHistoryOutcome } from '../lib/comfy-history.js';

const ACTIVE_RUN_STATUSES = ['queued', 'submitted'] as const;
const ORPHANED_PROMPT_GRACE_MS = 30_000;

/** One per ComfyUI server. It is asked every minute and can be off for weeks. */
const comfyOutages = new Map<string, ReturnType<typeof createOutageLog>>();

function comfyOutage(baseUrl: string) {
  let outage = comfyOutages.get(baseUrl);
  if (!outage) {
    outage = createOutageLog(`[Generation] ComfyUI at ${baseUrl}`);
    comfyOutages.set(baseUrl, outage);
  }
  return outage;
}
const DAY_NAMES = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
] as const;

type ScheduledRecipe = GenerationRecipe & {
  connection: { enabled: boolean };
  user: { timezone: string };
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function findPromptInComfyQueue(value: unknown, promptId: string): boolean | null {
  if (!isRecord(value)) return null;
  if (!Array.isArray(value.queue_running) || !Array.isArray(value.queue_pending)) return null;
  return [...value.queue_running, ...value.queue_pending].some(
    (entry) => Array.isArray(entry) && entry[1] === promptId
  );
}

export function countIsekaiUploadNodes(value: unknown): number {
  if (!isRecord(value)) return 0;
  return Object.values(value).filter((node) => isRecord(node) && node.class_type === 'IsekaiUpload')
    .length;
}

export function calculateInventoryRequest(
  availableDrafts: number,
  activeRuns: number,
  draftThreshold: number,
  generateQuantity: number
): number {
  if (activeRuns > 0 || availableDrafts >= draftThreshold) return 0;
  return generateQuantity;
}

export function isInventoryCheckDue(
  checkIntervalMinutes: number,
  now: Date,
  lastCheckedAt: Date | null
): boolean {
  if (!lastCheckedAt) return true;
  return now.getTime() - lastCheckedAt.getTime() >= checkIntervalMinutes * 60_000;
}

export function isScheduledNow(
  scheduleTime: string | null,
  daysOfWeek: unknown,
  timezone: string,
  now: Date,
  lastTriggeredAt: Date | null
): boolean {
  if (!scheduleTime) return false;
  const localNow = dateFnsTz.toZonedTime(now, timezone);
  const currentDay = DAY_NAMES[localNow.getDay()];
  const configuredDays = Array.isArray(daysOfWeek) ? daysOfWeek : DAY_NAMES;
  if (!configuredDays.includes(currentDay)) return false;

  if (lastTriggeredAt) {
    const lastLocal = dateFnsTz.toZonedTime(lastTriggeredAt, timezone);
    if (
      lastLocal.getFullYear() === localNow.getFullYear() &&
      lastLocal.getMonth() === localNow.getMonth() &&
      lastLocal.getDate() === localNow.getDate()
    ) {
      return false;
    }
  }

  const [hour, minute] = scheduleTime.split(':').map(Number);
  const minutesSinceTarget =
    localNow.getHours() * 60 + localNow.getMinutes() - (hour * 60 + minute);
  return minutesSinceTarget >= 0 && minutesSinceTarget < 7;
}

async function createRuns(
  recipe: ScheduledRecipe,
  quantity: number,
  now: Date,
  trigger: 'inventory' | 'scheduled'
): Promise<void> {
  const ids = Array.from({ length: quantity }, () => randomUUID());
  const created = await prisma.$transaction(async (tx) => {
    // The API and scheduler share this row lock, so only one trigger batch can
    // be active for a generator even when their checks happen concurrently.
    await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "generation_recipes"
      WHERE "id" = ${recipe.id}
      FOR UPDATE
    `;

    const activeRuns = await tx.generationRun.count({
      where: { recipeId: recipe.id, status: { in: [...ACTIVE_RUN_STATUSES] } },
    });
    if (activeRuns > 0) return false;

    await tx.generationWorkflow.createMany({
      data: [
        {
          userId: recipe.userId,
          workflowHash: recipe.workflowHash,
          workflow: recipe.workflow as Prisma.InputJsonValue,
        },
      ],
      skipDuplicates: true,
    });
    await tx.generationRun.createMany({
      data: ids.map((id) => ({
        id,
        userId: recipe.userId,
        recipeId: recipe.id,
        outputKey: `${id}:0`,
        trigger,
        workflowHash: recipe.workflowHash,
        workflowVersion: recipe.workflowVersion,
        outputPolicy: recipe.outputPolicy,
      })),
    });
    await tx.generationRecipe.update({
      where: { id: recipe.id },
      data: { lastTriggeredAt: now },
    });
    return true;
  });

  if (!created) return;
  for (const id of ids) await queueGenerationRun(id);
  console.log(`[Generation] ${recipe.name} queued ${quantity} workflow run(s)`);
}

async function processRecipe(recipe: ScheduledRecipe, now: Date): Promise<void> {
  const isScheduled = recipe.triggerMode.startsWith('scheduled_');
  if (
    !isScheduled &&
    !isInventoryCheckDue(recipe.cooldownMinutes, now, recipe.lastEvaluationLock)
  ) {
    return;
  }

  const lockCutoff = new Date(now.getTime() - 5 * 60_000);
  const lock = await prisma.generationRecipe.updateMany({
    where: {
      id: recipe.id,
      enabled: true,
      OR: [
        { isEvaluating: false },
        { lastEvaluationLock: null },
        { lastEvaluationLock: { lt: lockCutoff } },
      ],
    },
    data: { isEvaluating: true, lastEvaluationLock: now },
  });
  if (lock.count === 0) return;

  try {
    if (
      isScheduled &&
      !isScheduledNow(
        recipe.scheduleTime,
        recipe.daysOfWeek,
        recipe.user.timezone,
        now,
        recipe.lastTriggeredAt
      )
    ) {
      return;
    }
    if (recipe.triggerMode === 'scheduled_batch') {
      const quantity = recipe.scheduledQuantity;
      if (quantity > 0) await createRuns(recipe, quantity, now, 'scheduled');
      return;
    }

    const [availableDrafts, activeRuns] = await Promise.all([
      prisma.deviation.count({
        where: {
          userId: recipe.userId,
          status: 'draft',
          scheduledAt: null,
          executionLockId: null,
          stashItemId: null,
          files: { some: {} },
        },
      }),
      prisma.generationRun.count({
        where: { recipeId: recipe.id, status: { in: [...ACTIVE_RUN_STATUSES] } },
      }),
    ]);

    const quantity = calculateInventoryRequest(
      availableDrafts,
      activeRuns,
      recipe.lowWatermark,
      recipe.targetStock
    );
    if (quantity > 0) {
      await createRuns(
        recipe,
        quantity,
        now,
        recipe.triggerMode === 'inventory' ? 'inventory' : 'scheduled'
      );
    }
  } finally {
    await prisma.generationRecipe.updateMany({
      where: { id: recipe.id },
      data: { isEvaluating: false },
    });
  }
}

async function recoverQueuedRuns(): Promise<void> {
  const runs = await prisma.generationRun.findMany({
    where: { status: 'queued' },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
    take: 100,
  });
  for (const run of runs) {
    try {
      await queueGenerationRun(run.id);
    } catch (error) {
      logFailure(`[Generation] Could not recover queued run ${run.id}:`, error);
    }
  }
}

export async function reconcileSubmittedRuns(now: Date): Promise<void> {
  const runs = await prisma.generationRun.findMany({
    where: { status: 'submitted', comfyPromptId: { not: null } },
    select: {
      id: true,
      comfyPromptId: true,
      submittedAt: true,
      storedWorkflow: { select: { workflow: true } },
      recipe: { select: { connection: { select: { baseUrl: true } } } },
    },
    orderBy: { submittedAt: 'asc' },
    take: 100,
  });

  for (const run of runs) {
    if (!run.comfyPromptId) continue;
    const outage = comfyOutage(run.recipe.connection.baseUrl);
    try {
      const [historyResponse, queueResponse] = await Promise.all([
        fetch(`${run.recipe.connection.baseUrl}/history/${encodeURIComponent(run.comfyPromptId)}`, {
          signal: AbortSignal.timeout(5000),
        }),
        fetch(`${run.recipe.connection.baseUrl}/queue`, {
          signal: AbortSignal.timeout(5000),
        }),
      ]).catch((error) => {
        outage.down(error.cause?.code ?? error.message);
        return [];
      });
      if (!historyResponse || !queueResponse) continue;
      outage.up();
      if (!historyResponse.ok || !queueResponse.ok) continue;

      const [history, queue] = await Promise.all([historyResponse.json(), queueResponse.json()]);
      const outcome = readComfyHistoryOutcome(history, run.comfyPromptId);
      if (!outcome) {
        const isPastGracePeriod =
          run.submittedAt !== null &&
          now.getTime() - run.submittedAt.getTime() >= ORPHANED_PROMPT_GRACE_MS;
        if (!isPastGracePeriod || findPromptInComfyQueue(queue, run.comfyPromptId) !== false) {
          continue;
        }

        const canRetryIdempotently = countIsekaiUploadNodes(run.storedWorkflow.workflow) === 1;
        const updated = await prisma.generationRun.updateMany({
          where: { id: run.id, status: 'submitted', comfyPromptId: run.comfyPromptId },
          data: canRetryIdempotently
            ? {
                status: 'queued',
                comfyPromptId: null,
                submittedAt: null,
                completedAt: null,
                errorMessage: null,
              }
            : {
                status: 'failed',
                completedAt: now,
                errorMessage:
                  'ComfyUI restarted before completion; retry manually after checking for partial uploads.',
              },
        });

        if (updated.count > 0) {
          if (canRetryIdempotently) {
            await queueGenerationRun(run.id);
            console.warn(`[Generation] Retrying orphaned prompt ${run.id} after ComfyUI restart`);
          } else {
            console.error(
              `[Generation] Failed orphaned multi-upload prompt ${run.id} after ComfyUI restart`
            );
          }
        }
        continue;
      }

      await prisma.generationRun.updateMany({
        where: { id: run.id, status: 'submitted' },
        data:
          outcome.status === 'completed'
            ? { status: 'completed', completedAt: now, errorMessage: null }
            : { status: 'failed', completedAt: now, errorMessage: outcome.errorMessage },
      });
    } catch (error) {
      logFailure(`[Generation] Could not reconcile submitted run ${run.id}:`, error);
    }
  }
}

export async function runGenerationScheduler(now = new Date()): Promise<void> {
  const recipes = await prisma.generationRecipe.findMany({
    where: {
      enabled: true,
      triggerMode: { not: 'manual' },
      connection: { enabled: true },
    },
    include: {
      connection: { select: { enabled: true } },
      user: { select: { timezone: true } },
    },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
  });

  for (const recipe of recipes) {
    try {
      await processRecipe(recipe, now);
    } catch (error) {
      logFailure(`[Generation] Failed to evaluate ${recipe.id}:`, error);
    }
  }
}

export async function runGenerationMonitor(now = new Date()): Promise<void> {
  await recoverQueuedRuns();
  await reconcileSubmittedRuns(now);
}

export function startGenerationScheduler(): void {
  const scheduler = 'Generation Scheduler';
  const monitor = 'Generation Monitor';
  runAfterStart(scheduler, 1_000, 'initial check', () => runGenerationScheduler());
  runAfterStart(monitor, 1_000, 'initial check', () => runGenerationMonitor());
  runEvery(scheduler, 60_000, () => runGenerationScheduler());
  runEvery(monitor, 5_000, () => runGenerationMonitor());
  console.log('[Generation] Scheduler started (evaluates rules every minute)');
  console.log('[Generation] Monitor started (reconciles server queues every 5 seconds)');
}
