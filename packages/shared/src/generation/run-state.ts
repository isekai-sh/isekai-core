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

import { createHash } from 'node:crypto';
import type { GenerationRunStatus, Prisma } from '@prisma/client';

/** Failures in a row, of any kind, after which an automatic generator is paused. */
export const FAILURES_BEFORE_PAUSE = 3;

/** Wait after the first and the second failure in a row. */
const RETRY_DELAY_MINUTES = [5, 30];

export type GenerationRunOutcome =
  | { status: 'completed' }
  | {
      status: 'failed' | 'timed_out';
      errorMessage: string;
      /** False if the run never had a chance, as when the server was offline. */
      countsAsFailure: boolean;
    };

/** What Resume clears, and a change of what the generator runs. */
export const NO_GENERATOR_FAILURES = {
  pausedAt: null,
  pauseReason: null,
  consecutiveFailures: 0,
  nextAttemptAt: null,
} as const;

/**
 * The ComfyUI prompt id of a try. ComfyUI keeps the result of every id, so a retry needs a
 * new one. It is derived, not random: if the reply to a submission is lost, the same id
 * shows whether ComfyUI has it.
 */
export function comfyPromptIdFor(runId: string, attempt: number): string {
  if (attempt <= 1) return runId;
  const hex = createHash('sha256').update(`${runId}:${attempt}`).digest('hex');
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${variant}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join('-');
}

/**
 * The one way a run ends with a result. It also keeps the generator's count of failures in
 * a row, which lives on the generator so that pruning old runs cannot reset it. At the
 * limit an automatic generator is paused and the rest of its batch is cancelled.
 *
 * @param run.where the state the run must still be in, such as its status
 * @returns false if the run was no longer in that state; then nothing changed
 */
export async function finishGenerationRun(
  tx: Prisma.TransactionClient,
  run: { id: string; recipeId: string; where: Prisma.GenerationRunWhereInput },
  outcome: GenerationRunOutcome,
  options: { now?: Date; data?: { comfyPromptId: string } } = {}
): Promise<boolean> {
  const now = options.now ?? new Date();
  // Always the generator first, so that two runs ending at once cannot block each other
  await tx.$queryRaw`
    SELECT "id" FROM "generation_recipes" WHERE "id" = ${run.recipeId} FOR NO KEY UPDATE
  `;

  const ended = await tx.generationRun.updateMany({
    where: { ...run.where, id: run.id },
    data: {
      ...options.data,
      status: outcome.status,
      completedAt: now,
      errorMessage: outcome.status === 'completed' ? null : outcome.errorMessage,
    },
  });
  if (ended.count === 0) return false;

  if (outcome.status === 'completed') {
    // A pause stays until someone resumes the generator
    await tx.generationRecipe.updateMany({
      where: { id: run.recipeId },
      data: { consecutiveFailures: 0, nextAttemptAt: null },
    });
    return true;
  }
  if (!outcome.countsAsFailure) return true;

  const recipe = await tx.generationRecipe.update({
    where: { id: run.recipeId },
    data: { consecutiveFailures: { increment: 1 } },
    select: { name: true, consecutiveFailures: true, triggerMode: true, pausedAt: true },
  });
  // Nothing starts a manual generator again by itself
  if (recipe.triggerMode === 'manual' || recipe.pausedAt) return true;

  const failures = recipe.consecutiveFailures;
  if (failures < FAILURES_BEFORE_PAUSE) {
    const waitMinutes = RETRY_DELAY_MINUTES[failures - 1];
    await tx.generationRecipe.update({
      where: { id: run.recipeId },
      data: { nextAttemptAt: new Date(now.getTime() + waitMinutes * 60_000) },
    });
    return true;
  }

  await tx.generationRecipe.update({
    where: { id: run.recipeId },
    data: {
      pausedAt: now,
      pauseReason: `The last ${FAILURES_BEFORE_PAUSE} runs failed. Last error: ${outcome.errorMessage.slice(0, 500)}`,
      nextAttemptAt: null,
    },
  });
  // Runs that someone started or retried still go ahead
  await tx.generationRun.updateMany({
    where: {
      recipeId: run.recipeId,
      status: 'queued' satisfies GenerationRunStatus,
      trigger: { not: 'manual' },
      attempt: 1,
    },
    data: {
      status: 'cancelled',
      completedAt: now,
      errorMessage: 'Cancelled because the generator was paused after repeated failures',
    },
  });
  console.warn(
    `[Generation] Paused ${recipe.name} after ${failures} failures in a row: ${outcome.errorMessage}`
  );
  return true;
}
