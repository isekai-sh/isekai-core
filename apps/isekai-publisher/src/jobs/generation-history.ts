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

import type { Prisma } from '../db/index.js';
import { prisma } from '../db/index.js';
import { runAfterStart, runOnCron } from './background.js';

const RETENTION_DAYS = 30;
const BATCH_SIZE = 500;

/**
 * Delete runs without a result that ended more than 30 days ago. Completed runs stay, and so
 * does every run linked to a post. Small batches keep the locks short.
 */
export async function pruneGenerationHistory(now = new Date()): Promise<number> {
  // updatedAt is when the last try ended; old runs have no completedAt
  const isOld = {
    status: { in: ['failed', 'timed_out', 'cancelled'] },
    updatedAt: { lt: new Date(now.getTime() - RETENTION_DAYS * 24 * 60 * 60_000) },
    deviation: { is: null },
  } satisfies Prisma.GenerationRunWhereInput;

  let deleted = 0;
  for (;;) {
    const runs = await prisma.generationRun.findMany({
      where: isOld,
      select: { id: true },
      take: BATCH_SIZE,
    });
    if (runs.length === 0) break;
    // Checked again here: a run can be retried or get its post in between
    const batch = await prisma.generationRun.deleteMany({
      where: { ...isOld, id: { in: runs.map((run) => run.id) } },
    });
    deleted += batch.count;
    if (runs.length < BATCH_SIZE) break;
  }

  // Workflows that no run and no generator uses any more
  await prisma.$executeRaw`
    DELETE FROM "generation_workflows" w
    WHERE NOT EXISTS (
      SELECT 1 FROM "generation_runs" r
      WHERE r."user_id" = w."user_id" AND r."workflow_hash" = w."workflow_hash"
    ) AND NOT EXISTS (
      SELECT 1 FROM "generation_recipes" g
      WHERE g."user_id" = w."user_id" AND g."workflow_hash" = w."workflow_hash"
    )
  `;

  if (deleted > 0) console.log(`[Generation History] Deleted ${deleted} old runs without a result`);
  return deleted;
}

export function startGenerationHistory(): void {
  const label = 'Generation History';
  runAfterStart(label, 60_000, 'initial cleanup', () => pruneGenerationHistory());
  runOnCron(label, '41 3 * * *', () => pruneGenerationHistory());
  console.log('[Generation History] Cron job started (runs daily at 03:41)');
}
