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

/** What the automations of an account will do, from the same code that the publisher runs. */
import { randomUUID } from 'node:crypto';
import {
  forecast,
  FORECAST_DAYS,
  helperState,
  startRule,
  type Forecast,
  type ForecastAutomation,
  type ForecastRun,
} from '@isekai/shared';
import {
  MAX_COMING_ITEMS,
  type AutomationBlock,
  type AutomationPreview,
  type ComingItem,
  type ComingRun,
  type ComingUp,
  type HelperState,
  type Lasts,
  type PostRow,
  type PreviewInput,
  type ScheduleLine,
} from '@isekai/shared/api';
import { serverTimeZone } from '@isekai/shared/env';
import {
  formatDate,
  formatDateTime,
  fromZoned,
  runAfter,
  startOfDay,
  toZoned,
} from '@isekai/shared/schedule';
import { prisma } from '../db/index.js';
import type { AutomationScheduleRule } from '../db/index.js';
import { AppError } from '../middleware/error.js';
import { getHelperState } from './helper-state.js';
import { expectedTimes, getPause } from './pause.js';
import { postRowsByIds } from './post-row.js';
import { waitProblems, waitsForHelper } from './subscriber-jobs.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const LIKELY_SHOWN = 6;
const PREVIEW_RUNS = 8;
/** Longer than the longest wait for the next time of an automation, which is a week. */
const NEXT_RUN_MS = 9 * DAY_MS;
const MAX_WAITING_SHOWN = 200;

const TAKES = { fifo: 'oldest', lifo: 'newest', random: 'random' } as const;
const METHODS = { oldest: 'fifo', newest: 'lifo', random: 'random' } as const;

interface Account {
  pausedUntil: Date | null;
  helper: HelperState;
}

async function loadAccount(userId: string): Promise<Account> {
  const [user, helper] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { postingPausedUntil: true } }),
    getHelperState(userId),
  ]);
  return { pausedUntil: user?.postingPausedUntil ?? null, helper };
}

// ---------------------------------------------------------------------------
// Why an automation cannot post
// ---------------------------------------------------------------------------

function pausedBlock(until: Date | null): AutomationBlock {
  const end = until ? ` until ${formatDateTime(until, serverTimeZone())}` : '';
  return { reason: 'paused', text: `Posting is paused${end}`, fix: 'resume' };
}

const NO_TIMES: AutomationBlock = {
  reason: 'no_times',
  text: 'It has no time to post',
  fix: 'edit',
};

const RECONNECT: AutomationBlock = {
  reason: 'reconnect',
  text: 'DeviantArt has to be connected again',
  fix: 'reconnect',
};

/** Only for subscribers: nothing reaches them while the helper does not run. */
function helperBlock({ kind }: ForecastAutomation, helper: HelperState): AutomationBlock | null {
  if (kind !== 'subscription' || !['silent', 'never'].includes(helper.state)) return null;
  const days = helper.lastSeenAt
    ? Math.floor((Date.now() - Date.parse(helper.lastSeenAt)) / DAY_MS)
    : 0;
  const text = helper.lastSeenAt
    ? `Browser helper not seen for ${days === 1 ? 'a day' : `${days} days`}`
    : 'Browser helper has never connected';
  return { reason: 'helper_silent', text, fix: 'helper' };
}

function blockOf(run: ForecastRun, { pausedUntil, helper }: Account): AutomationBlock | null {
  if (run.skipped) return run.skipped === 'paused' ? pausedBlock(pausedUntil) : RECONNECT;
  if (run.available === 0) {
    return { reason: 'no_images', text: 'No images left by then', fix: 'add_images' };
  }
  return helperBlock(run.automation, helper);
}

// ---------------------------------------------------------------------------
// Coming runs
// ---------------------------------------------------------------------------

/** The pictures come with the posts, in one query for all runs. */
async function toComingRuns(
  userId: string,
  runs: ForecastRun[],
  account: Account
): Promise<ComingRun[]> {
  const ids = new Set(runs.flatMap((run) => run.likely.slice(0, LIKELY_SHOWN)));
  const posts = ids.size > 0 ? await postRowsByIds(userId, [...ids]) : [];
  const byId = new Map(posts.map((post) => [post.id, post]));
  return runs.map((run) => ({
    type: 'run',
    at: run.at.toISOString(),
    lateByUpTo: Math.round(run.automation.jitterMaxSeconds / 60),
    automation: { id: run.automation.id, name: run.automation.name },
    audience: run.automation.kind === 'subscription' ? { tiers: tiersOf(run.automation) } : null,
    wanted: run.wanted,
    available: run.available,
    takes: takesOf(run.automation),
    likely: run.likely.slice(0, LIKELY_SHOWN).flatMap((id) => {
      const post = byId.get(id);
      return post ? [{ id, title: post.title, picture: post.picture }] : [];
    }),
    blocked: blockOf(run, account),
  }));
}

function tiersOf(automation: ForecastAutomation): string[] {
  const { subscriptionTargetTierNames: names, subscriptionTierName: name } = automation;
  return names.length > 0 ? names : name ? [name] : [];
}

function takesOf({ draftSelectionMethod: method }: ForecastAutomation) {
  return TAKES[method as keyof typeof TAKES] ?? 'oldest';
}

function toLasts(lasts: Forecast['lasts']): Lasts | null {
  return lasts && { ...lasts, until: lasts.until?.toISOString() ?? null };
}

/** Posts with a time before `to`, also those that are late. The time is the one that counts now. */
async function scheduledPosts(userId: string, to: Date, limit?: number) {
  const expected = await expectedTimes(userId);
  const posts = await prisma.deviation.findMany({
    where: {
      userId,
      status: { in: ['scheduled', 'uploading', 'publishing'] },
      // A private upload for subscribers is shown with what waits for the browser helper
      NOT: { stashOnly: true, subscriptionQueues: { some: {} } },
      OR: [{ actualPublishAt: { lt: to } }, { actualPublishAt: null }],
    },
    orderBy: [{ actualPublishAt: 'asc' }, { id: 'asc' }],
    // Held posts come first here but may go out after others
    ...(limit ? { take: limit + expected.size } : {}),
    select: { id: true, scheduledAt: true, actualPublishAt: true, createdAt: true },
  });
  return posts
    .map((post) => ({
      id: post.id,
      at: expected.get(post.id) ?? post.scheduledAt ?? post.actualPublishAt ?? post.createdAt,
    }))
    .filter(({ at }) => at < to)
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}

async function toComingPosts(
  userId: string,
  posts: { id: string; at: Date }[]
): Promise<ComingItem[]> {
  const rows =
    posts.length > 0
      ? await postRowsByIds(
          userId,
          posts.map(({ id }) => id)
        )
      : [];
  const byId = new Map(rows.map((row) => [row.id, row]));
  return posts.flatMap(({ id, at }) => {
    const post = byId.get(id);
    return post ? [{ type: 'post' as const, at: at.toISOString(), post }] : [];
  });
}

const inOrder = (items: ComingItem[]) => items.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

const dayText = (date: Date) => {
  const { year, month, day } = toZoned(date, serverTimeZone());
  return [year, month, day].map((part) => String(part).padStart(2, '0')).join('-');
};

/** The start of a day such as "2027-01-01" in server time. */
export function parseDay(text: string): Date {
  const [year, month, day] = text.split('-').map(Number);
  const start = fromZoned({ year, month, day, hour: 0, minute: 0 }, serverTimeZone());
  if (Number.isNaN(start.getTime()) || dayText(start) !== text) {
    throw new AppError(400, 'This day does not exist.', { fields: { from: 'No such day.' } });
  }
  return start;
}

/** Posts with a time and planned runs of the account, in the order they go out. */
export async function comingUp(
  userId: string,
  range: {
    /** The first day, "2027-01-01" in server time */
    from: string;
    /** 1 to 31 */
    days: number;
  }
): Promise<ComingUp> {
  const now = new Date();
  const timeZone = serverTimeZone();
  const from = parseDay(range.from);
  const end = startOfDay(from, timeZone, range.days);
  const isFromToday = from <= now;

  const [account, pause, posts, plan] = await Promise.all([
    loadAccount(userId),
    getPause(userId),
    scheduledPosts(userId, end),
    forecast(prisma, userId, { now, to: new Date(end.getTime() - 1), timeZone }),
  ]);
  // What is late belongs to today
  const isInRange = ({ at }: { at: Date }) => at >= from || isFromToday;
  const shownPosts = posts.filter(isInRange);
  const shownRuns = plan.runs.filter(isInRange);

  // Too many: whole days go, from the end
  const times = [...shownPosts, ...shownRuns].map(({ at }) => at).sort((a, b) => +a - +b);
  let to = end;
  if (times.length > MAX_COMING_ITEMS) {
    const firstLeftOut = startOfDay(times[MAX_COMING_ITEMS], timeZone);
    to = firstLeftOut > from ? firstLeftOut : startOfDay(from, timeZone, 1);
  }
  const isShown = ({ at }: { at: Date }) => at < to;
  const [postItems, runItems, waitingForHelper] = await Promise.all([
    toComingPosts(userId, shownPosts.filter(isShown).slice(0, MAX_COMING_ITEMS)),
    toComingRuns(userId, shownRuns.filter(isShown).slice(0, MAX_COMING_ITEMS), account),
    loadWaiting(userId),
  ]);
  return {
    from: dayText(from),
    to: dayText(startOfDay(to, timeZone, -1)),
    items: inOrder([...postItems, ...runItems]).slice(0, MAX_COMING_ITEMS),
    waitingForHelper,
    lasts: toLasts(plan.lasts),
    pause,
  };
}

/** Posts that wait for the browser helper, longest first, with the reason if they are stuck. */
async function loadWaiting(userId: string): Promise<PostRow[]> {
  const waiting = await prisma.deviation.findMany({
    where: waitsForHelper(userId),
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
    take: MAX_WAITING_SHOWN,
    select: { id: true },
  });
  if (waiting.length === 0) return [];
  const ids = waiting.map(({ id }) => id);
  const [rows, problems] = await Promise.all([
    postRowsByIds(userId, ids),
    waitProblems(userId, ids),
  ]);
  return rows.map((row) => ({ ...row, problem: problems.get(row.id) ?? row.problem }));
}

/** For Home: the next ones that go out, also if they are more than 14 days away. */
export async function nextComingItems(
  userId: string,
  count: number
): Promise<{ items: ComingItem[]; lasts: Lasts | null }> {
  const now = new Date();
  const to = new Date(now.getTime() + 365 * DAY_MS);
  const [account, posts, plan] = await Promise.all([
    loadAccount(userId),
    scheduledPosts(userId, to, count),
    forecast(prisma, userId, {
      now,
      to: new Date(now.getTime() + FORECAST_DAYS * DAY_MS),
      timeZone: serverTimeZone(),
      isEnough: (runs) => runs.filter(({ skipped }) => skipped !== 'paused').length >= count,
    }),
  ]);
  const runs = plan.runs.filter(({ skipped }) => skipped !== 'paused');
  const items = inOrder([
    ...(await toComingPosts(userId, posts.slice(0, count))),
    ...(await toComingRuns(userId, runs.slice(0, count), account)),
  ]);
  return { items: items.slice(0, count), lasts: toLasts(plan.lasts) };
}

/** How long the Ready images last. The same answer as in Coming up. */
export async function readyLasts(userId: string): Promise<Lasts | null> {
  const now = new Date();
  const plan = await forecast(prisma, userId, { now, to: now, timeZone: serverTimeZone() });
  return toLasts(plan.lasts);
}

/** Scheduled posts and planned runs between two times, for GET /posts/times. */
export async function takenTimes(userId: string, from: Date, to: Date): Promise<Date[]> {
  const now = new Date();
  const [posts, plan] = await Promise.all([
    scheduledPosts(userId, to),
    forecast(prisma, userId, { now, to, timeZone: serverTimeZone(), withoutLasts: true }),
  ]);
  return [...posts, ...plan.runs.filter(({ skipped }) => !skipped)]
    .map(({ at }) => at)
    .filter((at) => at >= from && at < to)
    .sort((a, b) => a.getTime() - b.getTime());
}

// ---------------------------------------------------------------------------
// The editor
// ---------------------------------------------------------------------------

type RuleTimes = Pick<
  AutomationScheduleRule,
  'type' | 'timeOfDay' | 'intervalMinutes' | 'daysOfWeek' | 'deviationsPerInterval'
>;

function ruleTimes({ posts, times = [], everyMinutes, days }: ScheduleLine): RuleTimes[] {
  const common = { daysOfWeek: days, deviationsPerInterval: posts };
  if (everyMinutes) {
    return [{ ...common, type: 'fixed_interval', timeOfDay: null, intervalMinutes: everyMinutes }];
  }
  return times.map((timeOfDay) => ({
    ...common,
    type: 'fixed_time',
    timeOfDay,
    intervalMinutes: null,
  }));
}

/** The same for rules that run at the same times, which keep their next run when they are saved. */
const timesKey = ({ type, timeOfDay, intervalMinutes, daysOfWeek }: RuleTimes) =>
  JSON.stringify([
    type,
    timeOfDay?.padStart(5, '0'),
    intervalMinutes,
    Array.isArray(daysOfWeek) && daysOfWeek.length < 7 ? [...daysOfWeek].map(String).sort() : [],
  ]);

/** The automation as it will be once it is saved and on. */
async function asSaved(
  userId: string,
  input: PreviewInput,
  now: Date
): Promise<ForecastAutomation> {
  const saved = input.id
    ? await prisma.automation.findFirst({
        where: { id: input.id, userId },
        include: { scheduleRules: true },
      })
    : null;
  if (input.id && !saved) throw new AppError(404, 'Automation not found');
  const last = await prisma.automation.aggregate({ where: { userId }, _max: { sortOrder: true } });
  const tiers = input.audience.type === 'subscribers' ? input.audience.tiers : [];
  const id = saved?.id ?? randomUUID();
  const timeZone = serverTimeZone();

  const scheduleRules = input.schedule.flatMap(ruleTimes).map((times, index) => {
    const same = saved?.enabled
      ? saved.scheduleRules.find((rule) => rule.enabled && timesKey(rule) === timesKey(times))
      : undefined;
    return {
      id: same?.id ?? `new-${String(index).padStart(3, '0')}`,
      automationId: id,
      ...times,
      dailyQuota: null,
      nextRunAt: same?.nextRunAt ?? null,
      nextRunTimezone: same?.nextRunTimezone ?? null,
      priority: same?.priority ?? index,
      enabled: true,
      createdAt: now,
      updatedAt: now,
    };
  });
  // A time that has not run yet in this automation starts from now
  for (const rule of scheduleRules) {
    if (!rule.nextRunAt) Object.assign(rule, await startRule(prisma, rule, now, timeZone));
  }

  return {
    id,
    userId,
    name: input.name,
    description: null,
    color: '',
    icon: null,
    sortOrder: saved?.sortOrder ?? (last._max.sortOrder ?? 0) + 1,
    enabled: true,
    kind: input.audience.type === 'subscribers' ? 'subscription' : 'publishing',
    draftSelectionMethod: METHODS[input.takes],
    stashOnlyByDefault: input.privateOnly,
    subscriptionTierId: saved?.subscriptionTierId ?? null,
    // Of several tiers, the saved first one stays the first
    subscriptionTierName:
      tiers.find((tier) => tier === saved?.subscriptionTierName) ?? tiers[0] ?? null,
    subscriptionTargetTierNames: tiers,
    subscriptionDryRun: false,
    jitterMinSeconds: 0,
    jitterMaxSeconds: input.lateByUpTo * 60,
    lastExecutionLock: null,
    isExecuting: false,
    autoAddToSaleQueue: input.savedPriceId !== null,
    saleQueuePresetId: input.savedPriceId,
    notice: null,
    runNowPosts: null,
    runNowLogId: null,
    createdAt: saved?.createdAt ?? now,
    updatedAt: now,
    scheduleRules,
  };
}

/** For the editor, also of what is not saved yet. */
export async function previewAutomation(
  userId: string,
  input: PreviewInput
): Promise<Omit<AutomationPreview, 'sentence'>> {
  const now = new Date();
  const unsaved = await asSaved(userId, input, now);
  const isOwn = ({ automation }: ForecastRun) => automation.id === unsaved.id;
  let found = 0;
  const [account, plan] = await Promise.all([
    loadAccount(userId),
    forecast(prisma, userId, {
      now,
      to: new Date(now.getTime() + FORECAST_DAYS * DAY_MS),
      timeZone: serverTimeZone(),
      unsaved,
      isEnough: (runs) => {
        if (isOwn(runs.at(-1)!)) found++;
        return found >= PREVIEW_RUNS;
      },
    }),
  ]);
  return {
    runs: await toComingRuns(userId, plan.runs.filter(isOwn), account),
    lasts: toLasts(plan.lasts),
    sharedWith: plan.automations.length - 1,
  };
}

// ---------------------------------------------------------------------------
// The state of automations
// ---------------------------------------------------------------------------

export interface AutomationStatus {
  /** Null while it is off or cannot tell */
  nextAt: string | null;
  /** Null while it is off */
  block: AutomationBlock | null;
  warning: string | null;
}

/** By the id of the automation, all of the account. */
export async function automationStatuses(userId: string): Promise<Map<string, AutomationStatus>> {
  const now = new Date();
  const timeZone = serverTimeZone();
  const [account, all] = await Promise.all([
    loadAccount(userId),
    prisma.automation.findMany({ where: { userId }, select: { id: true } }),
  ]);
  const hasTimes = (rules: AutomationScheduleRule[]) =>
    rules.some((rule) => runAfter(rule, now, timeZone) !== null);
  const seen = new Set<string>();
  const start = Math.max(now.getTime(), Number(account.pausedUntil ?? 0));
  const plan = await forecast(prisma, userId, {
    now,
    to: new Date(start + NEXT_RUN_MS),
    timeZone,
    withoutLasts: true,
    isEnough: (runs, automations) => {
      const { automation, skipped } = runs.at(-1)!;
      if (!skipped) seen.add(automation.id);
      return automations.every(({ id, scheduleRules }) => seen.has(id) || !hasTimes(scheduleRules));
    },
  });
  const statuses = new Map<string, AutomationStatus>();
  for (const { id } of all) statuses.set(id, { nextAt: null, block: null, warning: null });
  for (const automation of plan.automations) {
    const runs = plan.runs.filter((run) => run.automation.id === automation.id);
    statuses.set(automation.id, {
      ...statusOf(automation, runs, account, plan.runs),
      ...(hasTimes(automation.scheduleRules) ? {} : { block: NO_TIMES }),
    });
  }
  return statuses;
}

function statusOf(
  automation: ForecastAutomation,
  runs: ForecastRun[],
  account: Account,
  ofAll: ForecastRun[]
): AutomationStatus {
  const next = runs.find(({ skipped }) => !skipped);
  const nextAt = next?.at.toISOString() ?? null;
  const skipped = runs.find((run) => run.skipped);
  if (skipped) return { nextAt, block: blockOf(skipped, account), warning: null };

  const silent = helperBlock(automation, account.helper);
  if (silent) return { nextAt, block: silent, warning: null };
  if (!next) return { nextAt, block: null, warning: null };

  const day = formatDate(next.at, serverTimeZone());
  if (next.available === 0) {
    const block: AutomationBlock = {
      reason: 'no_images',
      // With images in Ready, "none are left" would look wrong
      text: ofAll.some(({ available }) => available > 0)
        ? `Ready images are used up before its turn on ${day}`
        : `No Ready images are left for ${day}`,
      fix: 'add_images',
    };
    return { nextAt, block, warning: null };
  }
  const warnings = [];
  if (next.available < next.wanted) {
    warnings.push(`Only ${next.available} of ${next.wanted} images left for ${day}`);
  }
  const { state, lastSeenAt } = account.helper;
  if (automation.kind === 'subscription' && state === 'away' && lastSeenAt) {
    const seen = formatDateTime(new Date(lastSeenAt), serverTimeZone());
    warnings.push(`Browser helper last seen ${seen}`);
  }
  return { nextAt, block: null, warning: warnings.join('. ') || null };
}

/**
 * Automations that are on and cannot post. The app asks for it every 10 seconds. A pause is not
 * counted: it has its own line on every page, and somebody chose it.
 */
export async function countBlockedAutomations(userId: string): Promise<number> {
  const statuses = [...(await automationStatuses(userId)).values()];
  return statuses.filter(({ block }) => block && block.reason !== 'paused').length;
}
