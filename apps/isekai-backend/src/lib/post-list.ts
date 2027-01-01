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

/**
 * The lists of posts: pages, ids and counts of each tab.
 *
 * Written in SQL because an account can have 100,000 posts. A tab holds posts of several
 * statuses, and no index has those in one order. So each status is read in the order of its own
 * index, only as far as the page goes, and the results are merged. A test compares every tab with
 * `postState`.
 */
import { createHash } from 'crypto';
import {
  MAX_POST_IDS,
  PAGE_SIZE,
  TABS,
  type PostCounts,
  type PostFilter,
  type PostIds,
  type PostList,
  type PostQuery,
  type Tab,
} from '@isekai/shared/api';
import { logFailure } from '@isekai/shared/service';
import { Prisma, prisma } from '../db/index.js';
import { AppError } from '../middleware/error.js';
import { countBlockedAutomations } from './forecast.js';
import { getPause } from './pause.js';
import { postNotFound, postRowsByIds } from './post-row.js';

const { sql, join, empty } = Prisma;
type Sql = Prisma.Sql;

/** The posts at rest that the browser helper still has or gave up on. Same as `helperStage`. */
const helper = (userId: string) => sql`helper AS MATERIALIZED (
  SELECT "deviation_id", "stage", "failed_at" FROM (
    SELECT
      "deviation_id",
      max("updated_at") FILTER (WHERE "status" IN ('failed', 'needs_attention')) AS "failed_at",
      CASE
        WHEN bool_or(NOT "dry_run" AND "status" IN ('pending', 'processing')) THEN 'waiting'
        WHEN bool_or(NOT "dry_run" AND "status" IN ('failed', 'needs_attention')) THEN 'failed'
        WHEN bool_or("dry_run" AND "status" IN ('pending', 'processing')) THEN 'waiting'
        WHEN bool_or("dry_run" AND "status" IN ('failed', 'needs_attention'))
          AND NOT bool_or("dry_run" AND "status" = 'completed') THEN 'failed'
      END AS "stage"
    FROM "subscription_queue"
    WHERE "deviation_id" IN (
      SELECT "deviation_id" FROM "subscription_queue"
      WHERE "user_id" = ${userId}
        AND "status" IN ('pending', 'processing', 'failed', 'needs_attention')
    )
    GROUP BY "deviation_id"
  ) AS jobs
  WHERE "stage" IS NOT NULL
)`;
const NOT_WITH_HELPER = sql`d."id" NOT IN (SELECT "deviation_id" FROM helper)`;
const withHelper = (stage: 'waiting' | 'failed', date: Sql): Part => ({
  from: sql`helper h JOIN "deviations" d ON d."id" = h."deviation_id"`,
  where: sql`h."stage" = ${stage} AND d."status" IN ('draft', 'stashed')`,
  date,
});

const UNCHECKED = sql`(d."curation_status" = 'uncurated' OR (d."curation_status" IS NULL
  AND d."ingest_source" = 'direct_to_draft' AND d."curated_at" IS NULL))`;

/** Posts that one index has in order of `date`, or only a few */
interface Part {
  from?: Sql;
  where: Sql;
  date: Sql;
}

const ADDED = sql`d."created_at"`;
const KEPT = sql`d."curated_at"`;
const GOES_OUT = sql`d."actual_publish_at"`;
const PUBLISHED = sql`d."published_at"`;
const FAILED = sql`COALESCE(d."failed_at", d."updated_at")`;
const ALL_POSTS = sql`"deviations" d`;

/**
 * The same date for a post that left the tab, to find what is newer than it. A failed job has the
 * date of its failure instead.
 */
const DATE_OF_TAB: Record<Tab, Sql> = {
  review: ADDED,
  ready: sql`COALESCE(${KEPT}, ${ADDED})`,
  coming: sql`COALESCE(${GOES_OUT}, ${ADDED})`,
  published: sql`COALESCE(${PUBLISHED}, ${ADDED})`,
  failed: sql`CASE WHEN d."status" = 'failed' THEN ${FAILED} ELSE COALESCE(
    (SELECT h."failed_at" FROM helper h WHERE h."deviation_id" = d."id"), ${FAILED}) END`,
  trash: sql`COALESCE(d."discarded_at", d."updated_at")`,
};

function partsOf({ tab, unchecked }: PostFilter): Part[] {
  const is = (status: string) => sql`d."status" = ${status}::"DeviationStatus"`;
  /** A date that can be missing: those with it, then those with the date they were added */
  const dated = (where: Sql, date: Sql): Part[] => [
    { where: sql`${where} AND ${date} IS NOT NULL`, date },
    { where: sql`${where} AND ${date} IS NULL`, date: ADDED },
  ];
  switch (tab) {
    case undefined:
      return [{ where: sql`true`, date: ADDED }];
    case 'review':
      return [{ where: is('review'), date: ADDED }];
    case 'ready': {
      const drafts = sql`${is('draft')} AND ${NOT_WITH_HELPER}`;
      if (unchecked) {
        // Nobody has kept these, so they have only the date they were added
        return [
          { where: sql`${drafts} AND d."curation_status" = 'uncurated'`, date: ADDED },
          {
            where: sql`${drafts} AND d."curation_status" IS NULL AND ${KEPT} IS NULL`,
            date: ADDED,
          },
          { where: sql`${is('stashed')} AND ${NOT_WITH_HELPER}`, date: ADDED },
        ];
      }
      return [
        ...dated(drafts, KEPT),
        { where: sql`${is('stashed')} AND ${NOT_WITH_HELPER}`, date: DATE_OF_TAB.ready },
      ];
    }
    case 'coming':
      return [
        ...dated(is('scheduled'), GOES_OUT),
        ...dated(is('publishing'), GOES_OUT),
        ...dated(is('uploading'), GOES_OUT),
        withHelper('waiting', ADDED),
      ];
    case 'published':
      return dated(is('published'), PUBLISHED);
    case 'failed':
      return [{ where: is('failed'), date: FAILED }, withHelper('failed', sql`h."failed_at"`)];
    case 'trash':
      return [{ where: is('trashed'), date: DATE_OF_TAB.trash }];
  }
}

const MAX_SEARCH_WORDS = 10;
const escapeLike = (text: string) => text.replace(/[\\%_]/g, '\\$&');

function conditionsOf(userId: string, filter: PostFilter): Sql {
  const words = (filter.q ?? '').split(/\s+/).filter(Boolean).slice(0, MAX_SEARCH_WORDS);
  return join(
    [
      sql`d."user_id" = ${userId}`,
      filter.unchecked && sql`(d."status" = 'review' OR ${UNCHECKED})`,
      filter.private && sql`d."stash_item_id" IS NOT NULL AND d."status" <> 'published'`,
      filter.upload && sql`d."upload_batch_id" = ${filter.upload}`,
      filter.automation && sql`d."automation_id" = ${filter.automation}`,
      // Each word can be in another place: one in the title, one in a tag
      ...words.map((word) => {
        const like = `%${escapeLike(word)}%`;
        return sql`(d."title" ILIKE ${like}
          OR EXISTS (SELECT 1 FROM unnest(d."tags") AS tag WHERE tag ILIKE ${like}))`;
      }),
    ].filter((condition): condition is Sql => Boolean(condition)),
    ' AND '
  );
}

interface Place {
  date: string;
  id: string;
}
/** The columns have no timezone and hold UTC, so the text is read as it is. */
const placeSql = ({ date, id }: Place) => sql`(${date}::timestamp(3), ${id})`;

interface Order {
  isNewestFirst: boolean;
  after?: Place;
  before?: Place;
  limit: number;
}

/** SELECT id and date of the posts of a filter, in order */
function select(userId: string, filter: PostFilter, order: Order): Sql {
  const [direction, beyond, until] = order.isNewestFirst
    ? [sql`DESC`, sql`<`, sql`>`]
    : [sql`ASC`, sql`>`, sql`<`];
  const parts = partsOf(filter).map(
    ({ from = ALL_POSTS, where, date }) => sql`(
      SELECT d."id", ${date} AS "date" FROM ${from}
      WHERE ${conditionsOf(userId, filter)} AND ${where}
      ${order.after ? sql`AND (${date}, d."id") ${beyond} ${placeSql(order.after)}` : empty}
      ${order.before ? sql`AND (${date}, d."id") ${until} ${placeSql(order.before)}` : empty}
      ORDER BY ${date} ${direction}, d."id" ${direction} LIMIT ${order.limit}
    )`
  );
  return sql`SELECT "id", "date" FROM (${join(parts, ' UNION ALL ')}) AS posts
    ORDER BY "date" ${direction}, "id" ${direction} LIMIT ${order.limit}`;
}

const isNewestFirst = ({ tab, sort }: PostQuery) =>
  (sort ?? (tab === 'coming' ? 'oldest' : 'newest')) === 'newest';

async function find(userId: string, filter: PostFilter, order: Order): Promise<Place[]> {
  const rows = await prisma.$queryRaw<{ id: string; date: Date }[]>`
    WITH ${helper(userId)} ${select(userId, filter, order)}`;
  return rows.map(({ id, date }) => ({ id, date: date.toISOString() }));
}

async function countPosts(userId: string, filter: PostFilter): Promise<number> {
  const parts = partsOf(filter).map(
    ({ from = ALL_POSTS, where }) => sql`SELECT count(*) AS "count" FROM ${from}
      WHERE ${conditionsOf(userId, filter)} AND ${where}`
  );
  const [{ total }] = await prisma.$queryRaw<{ total: number }[]>`
    WITH ${helper(userId)}
    SELECT sum("count")::int AS "total" FROM (${join(parts, ' UNION ALL ')}) AS parts`;
  return total;
}

/** A cursor only continues the list it came from. */
const listKey = ({ cursor: _, newerThan: _n, limit: _l, ...filter }: PostQuery) =>
  createHash('sha256')
    .update(
      JSON.stringify(
        Object.entries(filter)
          .filter(([, value]) => value)
          .sort()
      )
    )
    .digest('base64url')
    .slice(0, 8);

const writeCursor = (query: PostQuery, { date, id }: Place) =>
  Buffer.from(JSON.stringify([listKey(query), date, id])).toString('base64url');

function readCursor(query: PostQuery): Place | undefined {
  if (query.cursor === undefined) return undefined;
  try {
    const [key, date, id] = JSON.parse(Buffer.from(query.cursor, 'base64url').toString());
    if (key !== listKey(query) || typeof id !== 'string') throw new Error('From another list');
    return { date: new Date(date).toISOString(), id };
  } catch {
    throw new AppError(400, 'This list has changed. Load it again.', {
      fields: { cursor: 'Does not belong to this list' },
    });
  }
}

/** Where a post is or was in the list. Null if it was deleted. */
async function placeOf(userId: string, { tab, unchecked }: PostQuery, id: string) {
  const date = !tab || unchecked ? ADDED : DATE_OF_TAB[tab];
  const [found] = await prisma.$queryRaw<{ date: Date }[]>`
    WITH ${helper(userId)}
    SELECT ${date} AS "date" FROM "deviations" d WHERE d."id" = ${id} AND d."user_id" = ${userId}`;
  return found ? { id, date: found.date.toISOString() } : null;
}

export async function listPosts(userId: string, query: PostQuery): Promise<PostList> {
  const limit = query.limit ?? PAGE_SIZE;
  const after = readCursor(query);
  const before = query.newerThan ? await placeOf(userId, query, query.newerThan) : undefined;
  const [found, total] = await Promise.all([
    before === null
      ? []
      : find(userId, query, {
          isNewestFirst: isNewestFirst(query),
          after,
          before,
          limit: limit + 1,
        }),
    countPosts(userId, query),
  ]);
  const page = found.slice(0, limit);
  return {
    items: await postRowsByIds(
      userId,
      page.map(({ id }) => id)
    ),
    next: found.length > limit ? writeCursor(query, page[page.length - 1]) : null,
    total,
  };
}

export async function listPostIds(
  userId: string,
  query: PostFilter & Pick<PostQuery, 'sort'>
): Promise<PostIds> {
  const found = await find(userId, query, {
    isNewestFirst: isNewestFirst(query),
    limit: MAX_POST_IDS + 1,
  });
  return {
    ids: found.slice(0, MAX_POST_IDS).map(({ id }) => id),
    cut: found.length > MAX_POST_IDS,
  };
}

/** Every open page asks for this every 10 seconds. */
export async function countTabs(userId: string): Promise<PostCounts> {
  const newest = TABS.map(
    (tab) => sql`SELECT ${`newest:${tab}`} AS "name", 0 AS "count", (
      SELECT "id" FROM (${select(userId, { tab }, { isNewestFirst: true, limit: 1 })}) AS newest
    ) AS "id"`
  );
  const [rows, user, blockedAutomations] = await Promise.all([
    prisma.$queryRaw<{ name: string; count: number; id: string | null }[]>`
      WITH ${helper(userId)}
      SELECT "status"::text AS "name", count(*)::int AS "count", NULL AS "id"
      FROM "deviations" WHERE "user_id" = ${userId} GROUP BY "status"
      UNION ALL
      SELECT 'helper:' || h."stage", count(*)::int, NULL
      FROM helper h JOIN "deviations" d ON d."id" = h."deviation_id"
      WHERE d."status" IN ('draft', 'stashed') GROUP BY h."stage"
      UNION ALL
      SELECT 'unchecked', count(*)::int, NULL FROM "deviations" d
      WHERE d."user_id" = ${userId} AND d."status" IN ('draft', 'stashed') AND ${UNCHECKED}
        AND ${NOT_WITH_HELPER}
      UNION ALL ${join(newest, ' UNION ALL ')}`,
    prisma.user.findUnique({ where: { id: userId }, select: { postingPausedAt: true } }),
    // A mark in the menu. Without it the lists still have to refresh.
    countBlockedAutomations(userId).catch((error) => {
      logFailure('[Posts] Could not count the automations that cannot post:', error);
      return 0;
    }),
  ]);
  if (!user) throw postNotFound();

  const count = (...names: string[]) =>
    rows.filter(({ name }) => names.includes(name)).reduce((sum, row) => sum + row.count, 0);
  const tab = (name: Tab, total: number) => ({
    total,
    newest: rows.find((row) => row.name === `newest:${name}`)?.id ?? null,
  });
  const ready = count('draft', 'stashed') - count('helper:waiting', 'helper:failed');
  return {
    review: tab('review', count('review')),
    ready: tab('ready', ready),
    coming: tab('coming', count('scheduled', 'uploading', 'publishing', 'helper:waiting')),
    published: tab('published', count('published')),
    failed: tab('failed', count('failed', 'helper:failed')),
    trash: tab('trash', count('trashed')),
    unchecked: count('unchecked'),
    paused: user.postingPausedAt ? await getPause(userId) : null,
    blockedAutomations,
  };
}
