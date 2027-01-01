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

/** What the automations of an account did: one row for every planned time, also if it posted nothing. */

import type { HistoryList, PostRow, RunDetail, RunRow } from '@isekai/shared/api';
import { z } from 'zod';
import { prisma } from '../db/index.js';
import type { AutomationExecutionLog, Prisma } from '../db/index.js';
import { AppError } from '../middleware/error.js';
import { problemText } from '../mcp/text.js';
import { findPostRows, postRowsByIds, tabWhere } from './post-row.js';

const SAMPLE_SIZE = 4;

const withAutomation = {
  automation: { select: { id: true, name: true } },
} as const satisfies Prisma.AutomationExecutionLogInclude;
type Run = Prisma.AutomationExecutionLogGetPayload<{ include: typeof withAutomation }>;

/** Older versions only saved these sentences. */
const OLD_NO_IMAGES = /^No (eligible )?drafts available/;

/** Why a run did not do all it should. Also for agents. */
export function reasonOf(
  run: Pick<
    AutomationExecutionLog,
    'outcome' | 'reasonCode' | 'errorMessage' | 'requestedCount' | 'scheduledCount'
  >
): RunRow['reason'] {
  // While it works, the entry holds what will be true if it never ends
  if (run.outcome === 'working') return null;
  const code =
    run.reasonCode ?? (OLD_NO_IMAGES.test(run.errorMessage ?? '') ? ('no_images' as const) : null);
  if (!code) return null;
  const { scheduledCount: taken, requestedCount: wanted } = run;
  const texts = {
    no_images:
      taken > 0 && wanted
        ? `Only ${taken} of ${wanted} images were left.`
        : 'No Ready images were left.',
    waiting_for_check: 'The images are still waiting for your browser helper.',
    helper_silent: 'Your browser helper was not running.',
    upload_failed: 'DeviantArt did not accept the upload.',
    paused: 'Posting was paused.',
    reconnect: 'DeviantArt had to be reconnected.',
    server_off: 'The server was off.',
    interrupted: 'It was interrupted before it finished.',
    other: problemText(run.errorMessage) ?? 'Something went wrong.',
  };
  return { code, text: texts[code] };
}

/**
 * Posts that are where the run sent them: published, or only uploaded if the automation keeps them
 * private.
 */
const wentOutWhere = (userId: string): Prisma.DeviationWhereInput => ({
  OR: [
    tabWhere(userId, 'published'),
    { userId, status: 'draft', stashItemId: { not: null }, subscriptionQueues: { none: {} } },
  ],
});

async function countByRun(where: Prisma.DeviationWhereInput, runIds: string[]) {
  const counts = await prisma.deviation.groupBy({
    by: ['automationRunId'],
    where: { AND: [where, { automationRunId: { in: runIds } }] },
    _count: { _all: true },
  });
  return new Map(counts.map(({ automationRunId, _count }) => [automationRunId, _count._all]));
}

/** The first posts of each run. */
async function samples(userId: string, runIds: string[]): Promise<Map<string, PostRow[]>> {
  const found = await prisma.$queryRaw<{ id: string; runId: string }[]>`
    SELECT "id", "runId"
    FROM (
      SELECT
        "id",
        "automation_run_id" AS "runId",
        row_number() OVER (
          PARTITION BY "automation_run_id" ORDER BY "actual_publish_at", "created_at", "id"
        ) AS "place"
      FROM "deviations"
      WHERE "user_id" = ${userId} AND "automation_run_id" = ANY(${runIds})
    ) numbered
    WHERE "place" <= ${SAMPLE_SIZE}
    ORDER BY "runId", "place"`;
  const rows = await postRowsByIds(
    userId,
    found.map(({ id }) => id)
  );
  const byId = new Map(rows.map((row) => [row.id, row]));
  const result = new Map<string, PostRow[]>();
  for (const { id, runId } of found) {
    const row = byId.get(id);
    if (row) result.set(runId, [...(result.get(runId) ?? []), row]);
  }
  return result;
}

async function toRows(userId: string, runs: Run[]): Promise<RunRow[]> {
  const withPosts = runs.filter((run) => run.scheduledCount > 0).map(({ id }) => id);
  const [wentOut, failed, coming, sample] =
    withPosts.length > 0
      ? await Promise.all([
          countByRun(wentOutWhere(userId), withPosts),
          countByRun(tabWhere(userId, 'failed'), withPosts),
          countByRun(tabWhere(userId, 'coming'), withPosts),
          samples(userId, withPosts),
        ])
      : [new Map(), new Map(), new Map(), new Map()];

  return runs.map((run) => {
    const taken = run.scheduledCount;
    const out = wentOut.get(run.id) ?? 0;
    const bad = failed.get(run.id) ?? 0;
    let outcome = run.outcome ?? (taken > 0 ? 'done' : 'nothing');
    // The run took its images, and then DeviantArt refused some
    if (bad > 0 && (outcome === 'done' || outcome === 'partly')) {
      outcome = bad >= taken ? 'nothing' : 'partly';
    }
    const text =
      bad === 1 ? '1 post could not be published.' : `${bad} posts could not be published.`;
    return {
      id: run.id,
      automation: run.automation,
      plannedFor: run.plannedFor.toISOString(),
      plannedUntil: run.plannedUntil?.toISOString() ?? null,
      missed: run.missedCount,
      wanted: run.requestedCount ?? taken,
      taken,
      wentOut: out,
      failed: bad,
      onTheWay: coming.get(run.id) ?? 0,
      outcome,
      reason: reasonOf(run) ?? (bad > 0 ? { code: 'other', text } : null),
      manual: run.isManual,
      detailed: run.requestedCount !== null,
      sample: sample.get(run.id) ?? [],
    };
  });
}

/** The last run of each automation that has one. */
export async function lastRuns(
  userId: string,
  automationIds: string[]
): Promise<Map<string, RunRow>> {
  const newest = await prisma.$queryRaw<{ id: string }[]>`
    SELECT DISTINCT ON (run."automation_id") run."id"
    FROM "automation_execution_logs" run
    JOIN "automations" a ON a."id" = run."automation_id"
    WHERE a."user_id" = ${userId} AND run."automation_id" = ANY(${automationIds})
    ORDER BY run."automation_id", run."planned_for" DESC, run."id" DESC`;
  const runs = await prisma.automationExecutionLog.findMany({
    where: { id: { in: newest.map(({ id }) => id) } },
    include: withAutomation,
  });
  const rows = await toRows(userId, runs);
  return new Map(rows.map((row) => [row.automation.id, row]));
}

const placeSchema = z.tuple([z.coerce.date(), z.string()]);

function readCursor(cursor: string): [Date, string] {
  try {
    return placeSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString())) as [
      Date,
      string,
    ];
  } catch {
    throw new AppError(400, 'This page of the list does not exist. Open the list again.');
  }
}

/** Every planned time, newest first. */
export async function listRuns(
  userId: string,
  query: { automation?: string; problems?: boolean; cursor?: string; limit: number }
): Promise<HistoryList> {
  const where: Prisma.AutomationExecutionLogWhereInput[] = [
    { automation: { userId }, automationId: query.automation },
  ];
  if (query.problems) {
    where.push({
      OR: [
        { outcome: { in: ['partly', 'nothing', 'skipped', 'missed'] } },
        { posts: { some: tabWhere(userId, 'failed') } },
      ],
    });
  }
  if (query.cursor) {
    const [plannedFor, id] = readCursor(query.cursor);
    where.push({ OR: [{ plannedFor: { lt: plannedFor } }, { plannedFor, id: { lt: id } }] });
  }
  const runs = await prisma.automationExecutionLog.findMany({
    where: { AND: where },
    orderBy: [{ plannedFor: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
    include: withAutomation,
  });
  const page = runs.slice(0, query.limit);
  const last = page[page.length - 1];
  return {
    items: await toRows(userId, page),
    next:
      runs.length > query.limit
        ? Buffer.from(JSON.stringify([last.plannedFor, last.id])).toString('base64url')
        : null,
  };
}

/** One run with all its posts. */
export async function getRun(userId: string, id: string): Promise<RunDetail> {
  const run = await prisma.automationExecutionLog.findFirst({
    where: { id, automation: { userId } },
    include: withAutomation,
  });
  if (!run)
    throw new AppError(404, 'This run was not found. Its automation may have been deleted.');
  const [[row], posts] = await Promise.all([
    toRows(userId, [run]),
    run.scheduledCount > 0
      ? findPostRows(userId, {
          where: { automationRunId: id },
          orderBy: [{ actualPublishAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        })
      : [],
  ]);
  return { ...row, posts };
}
