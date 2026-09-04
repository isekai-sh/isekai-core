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
import cron from 'node-cron';
import * as dateFnsTz from 'date-fns-tz';
import { prisma } from '../db/index.js';
import type { GenerationRecipe, Prisma } from '../db/index.js';
import { queueGenerationRun } from '../queues/generation.js';

const ACTIVE_RUN_STATUSES = ['queued', 'submitted'] as const;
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

export function calculateInventoryRequest(
  availableStock: number,
  pendingOutputs: number,
  lowWatermark: number,
  targetStock: number,
  maxPerRun: number,
  remainingDailyCapacity: number
): number {
  const effectiveStock = availableStock + pendingOutputs;
  if (effectiveStock > lowWatermark || remainingDailyCapacity <= 0) return 0;
  return Math.max(0, Math.min(targetStock - effectiveStock, maxPerRun, remainingDailyCapacity));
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

function isCooldownElapsed(recipe: GenerationRecipe, now: Date): boolean {
  if (!recipe.lastTriggeredAt) return true;
  return now.getTime() - recipe.lastTriggeredAt.getTime() >= recipe.cooldownMinutes * 60_000;
}

function startOfUserDay(now: Date, timezone: string): Date {
  const localNow = dateFnsTz.toZonedTime(now, timezone);
  localNow.setHours(0, 0, 0, 0);
  return dateFnsTz.fromZonedTime(localNow, timezone);
}

async function createRuns(
  recipe: ScheduledRecipe,
  quantity: number,
  now: Date,
  trigger: 'inventory' | 'scheduled'
): Promise<void> {
  const ids = Array.from({ length: quantity }, () => randomUUID());
  await prisma.$transaction(async (tx) => {
    await tx.generationRun.createMany({
      data: ids.map((id) => ({
        id,
        userId: recipe.userId,
        recipeId: recipe.id,
        outputKey: `${id}:0`,
        trigger,
        workflow: recipe.workflow as Prisma.InputJsonValue,
        workflowHash: recipe.workflowHash,
        workflowVersion: recipe.workflowVersion,
        outputPolicy: recipe.outputPolicy,
      })),
    });
    await tx.generationRecipe.update({
      where: { id: recipe.id },
      data: { lastTriggeredAt: now },
    });
  });

  for (const id of ids) await queueGenerationRun(id);
  console.log(`[Generation] ${recipe.name} queued ${quantity} workflow run(s)`);
}

async function processRecipe(recipe: ScheduledRecipe, now: Date): Promise<void> {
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
    const isScheduled = recipe.triggerMode.startsWith('scheduled_');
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
    if (!isScheduled && !isCooldownElapsed(recipe, now)) return;

    const generatedToday = await prisma.generationRun.count({
      where: {
        recipeId: recipe.id,
        createdAt: { gte: startOfUserDay(now, recipe.user.timezone) },
        status: { not: 'cancelled' },
      },
    });
    const remainingDailyCapacity = Math.max(0, recipe.maxPerDay - generatedToday);
    if (remainingDailyCapacity === 0) return;

    if (recipe.triggerMode === 'scheduled_batch') {
      const quantity = Math.min(recipe.scheduledQuantity, recipe.maxPerRun, remainingDailyCapacity);
      if (quantity > 0) await createRuns(recipe, quantity, now, 'scheduled');
      return;
    }

    const [availableStock, pendingOutputs] = await Promise.all([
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
        where: { userId: recipe.userId, status: { in: [...ACTIVE_RUN_STATUSES] } },
      }),
    ]);

    const quantity = calculateInventoryRequest(
      availableStock,
      pendingOutputs,
      recipe.lowWatermark,
      recipe.targetStock,
      recipe.maxPerRun,
      remainingDailyCapacity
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
      data: { isEvaluating: false, lastEvaluationLock: null },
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
      console.error(`[Generation] Could not recover queued run ${run.id}:`, error);
    }
  }
}

async function expireTimedOutRuns(now: Date): Promise<void> {
  const runs = await prisma.generationRun.findMany({
    where: { status: 'submitted', submittedAt: { not: null } },
    select: { id: true, submittedAt: true, recipe: { select: { timeoutMinutes: true } } },
    orderBy: { submittedAt: 'asc' },
    take: 100,
  });

  for (const run of runs) {
    if (!run.submittedAt) continue;
    const expiresAt = run.submittedAt.getTime() + run.recipe.timeoutMinutes * 60_000;
    if (expiresAt > now.getTime()) continue;
    await prisma.generationRun.updateMany({
      where: { id: run.id, status: 'submitted' },
      data: {
        status: 'timed_out',
        errorMessage: 'ComfyUI did not upload an output before the configured timeout',
      },
    });
  }
}

export async function runGenerationScheduler(now = new Date()): Promise<void> {
  await recoverQueuedRuns();
  await expireTimedOutRuns(now);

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
      console.error(`[Generation] Failed to evaluate ${recipe.id}:`, error);
    }
  }
}

export function startGenerationScheduler(): void {
  setTimeout(() => void runGenerationScheduler(), 10_000);
  cron.schedule('* * * * *', () => void runGenerationScheduler());
  console.log('[Generation] Scheduler started (runs every minute)');
}
