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
import {
  ComfyUnreachableError,
  checkComfyServer,
  finishGenerationRun,
  readComfyJson,
  recordComfyAnswer,
  recordComfyFailure,
  savedNextRun,
} from '@isekai/shared';
import { serverTimeZone } from '@isekai/shared/env';
import { firstRun, planRun } from '@isekai/shared/schedule';
import { logFailure } from '@isekai/shared/service';
import { prisma } from '../db/index.js';
import type { GenerationRecipe, Prisma } from '../db/index.js';
import { readComfyHistoryOutcome } from '../lib/comfy-history.js';
import { queueGenerationRun } from '../queues/generation.js';
import { runAfterStart, runEvery } from './background.js';

export { readComfyHistoryOutcome } from '../lib/comfy-history.js';

const ACTIVE_RUN_STATUSES = ['queued', 'submitted'] as const;
const ORPHANED_PROMPT_GRACE_MS = 30_000;
/** Tries of one run that ComfyUI loses by restarting. The workflow may be what crashes it. */
const MAX_TRIES_AFTER_RESTART = 3;

type ScheduledRecipe = GenerationRecipe & {
  connection: { enabled: boolean };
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

/** The daily schedule of a generator, as a schedule rule. */
function scheduleOf(recipe: GenerationRecipe) {
  return {
    type: 'fixed_time',
    timeOfDay: recipe.scheduleTime,
    daysOfWeek: recipe.daysOfWeek,
  };
}

/** Move a generator to its next planned run. Only one publisher can do it for each run. */
async function saveNextRun(
  db: Prisma.TransactionClient,
  recipe: GenerationRecipe,
  nextRunAt: Date | null
): Promise<boolean> {
  const { scheduleTime, nextRunAt: planned, nextRunTimezone } = recipe;
  const saved = await db.generationRecipe.updateMany({
    // Not if it was edited since it was read
    where: { id: recipe.id, enabled: true, scheduleTime, nextRunAt: planned, nextRunTimezone },
    data: { nextRunAt, nextRunTimezone: serverTimeZone() },
  });
  return saved.count > 0;
}

interface DueRun {
  /** The run after this one */
  next: Date | null;
}

/** The planned run of a generator if it is due now. */
async function dueRun(recipe: GenerationRecipe, now: Date): Promise<DueRun | undefined> {
  const timeZone = serverTimeZone();
  const planned = savedNextRun(recipe, timeZone);
  if (!planned) {
    // New to this timezone: keep the hour, and run nothing now
    const lastZone = recipe.nextRunTimezone ?? 'UTC';
    const last = recipe.lastTriggeredAt && {
      at: planRun(scheduleOf(recipe), new Date(0), recipe.lastTriggeredAt, lastZone).slot,
      timeZone: lastZone,
    };
    await saveNextRun(prisma, recipe, firstRun(scheduleOf(recipe), now, timeZone, last));
    return undefined;
  }
  if (planned > now) return undefined;

  const { isDue, next } = planRun(scheduleOf(recipe), planned, now, timeZone);
  if (isDue) return { next };
  await saveNextRun(prisma, recipe, next);
  return undefined;
}

async function createRuns(
  recipe: ScheduledRecipe,
  quantity: number,
  now: Date,
  trigger: 'inventory' | 'scheduled',
  due?: DueRun
): Promise<void> {
  const ids = Array.from({ length: quantity }, () => randomUUID());
  const created = await prisma.$transaction(async (tx) => {
    // The API and scheduler share this row lock, so only one trigger batch can
    // be active for a generator even when their checks happen concurrently.
    const [locked] = await tx.$queryRaw<Array<{ paused_at: Date | null }>>`
      SELECT "paused_at"
      FROM "generation_recipes"
      WHERE "id" = ${recipe.id}
      FOR UPDATE
    `;
    if (!locked || locked.paused_at) return false;

    const activeRuns = await tx.generationRun.count({
      where: { recipeId: recipe.id, status: { in: [...ACTIVE_RUN_STATUSES] } },
    });
    // A planned run stays due until the active batch has finished
    if (activeRuns > 0) return false;
    if (due && !(await saveNextRun(tx, recipe, due.next))) return false;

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
  const due = isScheduled ? await dueRun(recipe, now) : undefined;
  if (isScheduled && !due) return;
  // A scheduled generator keeps its slot; its runs wait in the queue instead
  if (!isScheduled && recipe.nextAttemptAt && recipe.nextAttemptAt > now) return;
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
    if (recipe.triggerMode === 'scheduled_batch') {
      const quantity = recipe.scheduledQuantity;
      if (quantity > 0) await createRuns(recipe, quantity, now, 'scheduled', due);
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
        recipe.triggerMode === 'inventory' ? 'inventory' : 'scheduled',
        due
      );
    } else if (due && activeRuns === 0) {
      await saveNextRun(prisma, recipe, due.next); // There are enough drafts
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
      recipeId: true,
      attempt: true,
      comfyPromptId: true,
      submittedAt: true,
      storedWorkflow: { select: { workflow: true } },
      recipe: { select: { timeoutMinutes: true, connection: { select: { baseUrl: true } } } },
    },
    orderBy: { submittedAt: 'asc' },
    take: 100,
  });

  for (const run of runs) {
    if (!run.comfyPromptId) continue;
    const { timeoutMinutes, connection } = run.recipe;
    const { baseUrl } = connection;
    const waitedMs = run.submittedAt ? now.getTime() - run.submittedAt.getTime() : 0;
    const isOverdue = waitedMs >= timeoutMinutes * 60_000;
    const finish = (outcome: Parameters<typeof finishGenerationRun>[2]) =>
      prisma.$transaction((tx) =>
        finishGenerationRun(
          tx,
          {
            id: run.id,
            recipeId: run.recipeId,
            where: { status: 'submitted', comfyPromptId: run.comfyPromptId },
          },
          outcome,
          { now }
        )
      );

    try {
      let history: unknown;
      let queue: unknown;
      try {
        [history, queue] = await Promise.all([
          readComfyJson(baseUrl, `/history/${encodeURIComponent(run.comfyPromptId)}`),
          readComfyJson(baseUrl, '/queue'),
        ]);
      } catch (error) {
        if (!(error instanceof ComfyUnreachableError)) throw error;
        await recordComfyFailure(prisma, baseUrl, error.message, now);
        if (isOverdue) {
          await finish({
            status: 'timed_out',
            errorMessage: `ComfyUI stopped answering before this run finished: ${error.message}`,
            countsAsFailure: false,
          });
        }
        continue;
      }
      await recordComfyAnswer(prisma, baseUrl, now);

      const outcome = readComfyHistoryOutcome(history, run.comfyPromptId);
      if (outcome) {
        await finish(
          outcome.status === 'completed' ? outcome : { ...outcome, countsAsFailure: true }
        );
        continue;
      }

      if (findPromptInComfyQueue(queue, run.comfyPromptId) !== false) {
        if (isOverdue) {
          await finish({
            status: 'timed_out',
            errorMessage: `ComfyUI did not finish this run within ${timeoutMinutes} minutes`,
            countsAsFailure: true,
          });
        }
        continue;
      }
      if (!run.submittedAt || waitedMs < ORPHANED_PROMPT_GRACE_MS) continue;

      if (countIsekaiUploadNodes(run.storedWorkflow.workflow) !== 1) {
        await finish({
          status: 'failed',
          errorMessage:
            'ComfyUI restarted before completion; retry manually after checking for partial uploads.',
          countsAsFailure: true,
        });
        console.error(
          `[Generation] Failed orphaned multi-upload prompt ${run.id} after ComfyUI restart`
        );
        continue;
      }
      if (run.attempt >= MAX_TRIES_AFTER_RESTART) {
        await finish({
          status: 'failed',
          errorMessage: `ComfyUI restarted before this run finished, ${run.attempt} tries in a row`,
          countsAsFailure: true,
        });
        continue;
      }

      const requeued = await prisma.generationRun.updateMany({
        where: { id: run.id, status: 'submitted', comfyPromptId: run.comfyPromptId },
        data: {
          status: 'queued',
          attempt: { increment: 1 },
          comfyPromptId: null,
          submittedAt: null,
          completedAt: null,
          errorMessage: null,
        },
      });
      if (requeued.count > 0) {
        await queueGenerationRun(run.id);
        console.warn(`[Generation] Retrying orphaned prompt ${run.id} after ComfyUI restart`);
      }
    } catch (error) {
      logFailure(`[Generation] Could not reconcile submitted run ${run.id}:`, error);
    }
  }
}

/**
 * End queued runs whose server has been offline for the generator's time limit, so that they
 * do not all start when it returns. Runs that only wait for their turn have no limit.
 */
export async function endRunsOfOfflineServers(now: Date): Promise<void> {
  const runs = await prisma.generationRun.findMany({
    where: { status: 'queued', recipe: { connection: { unreachableSince: { not: null } } } },
    select: {
      id: true,
      recipeId: true,
      createdAt: true,
      recipe: {
        select: {
          timeoutMinutes: true,
          connection: { select: { baseUrl: true, unreachableSince: true } },
        },
      },
    },
    orderBy: { createdAt: 'asc' },
  });
  const answers = new Map<string, string | null>();

  for (const run of runs) {
    const { timeoutMinutes, connection } = run.recipe;
    if (!connection.unreachableSince) continue;
    const waitingSince = Math.max(run.createdAt.getTime(), connection.unreachableSince.getTime());
    if (now.getTime() - waitingSince < timeoutMinutes * 60_000) continue;

    // The saved state can be old if the publisher was stopped, so ask once more
    if (!answers.has(connection.baseUrl)) {
      answers.set(connection.baseUrl, await checkComfyServer(prisma, connection.baseUrl, now));
    }
    const reason = answers.get(connection.baseUrl);
    if (!reason) continue;
    await prisma.$transaction((tx) =>
      finishGenerationRun(
        tx,
        { id: run.id, recipeId: run.recipeId, where: { status: 'queued' } },
        {
          status: 'timed_out',
          errorMessage: `ComfyUI was offline for ${timeoutMinutes} minutes, so this run was not started: ${reason}`,
          countsAsFailure: false,
        },
        { now }
      )
    );
  }
}

/** Save for every server in use whether it answers, once for all accounts that share it. */
export async function checkComfyServers(now: Date): Promise<void> {
  const servers = await prisma.comfyConnection.findMany({
    where: { enabled: true },
    distinct: ['baseUrl'],
    select: { baseUrl: true },
  });
  await Promise.all(servers.map(({ baseUrl }) => checkComfyServer(prisma, baseUrl, now)));
}

export async function runGenerationScheduler(now = new Date()): Promise<void> {
  await checkComfyServers(now);
  const recipes = await prisma.generationRecipe.findMany({
    where: {
      enabled: true,
      triggerMode: { not: 'manual' },
      pausedAt: null,
      // While the server is offline nothing is created, so nothing piles up
      connection: { enabled: true, unreachableSince: null },
    },
    include: {
      connection: { select: { enabled: true } },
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
  await endRunsOfOfflineServers(now);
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
