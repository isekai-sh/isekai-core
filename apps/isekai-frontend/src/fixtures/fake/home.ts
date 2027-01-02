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

import type {
  ComingItem,
  ComingUp,
  Home,
  Lasts,
  NeedsYou,
  PauseState,
  PostDetail,
} from '@isekai/shared/api';
import { fromZoned, startOfDay, toZoned } from '@isekai/shared/schedule';
import { aComingRun, FIXTURE_TIME_ZONE, inDays, inMinutes, toRow } from '../rows';
import type { AccountData } from '../world';
import type { Routes } from './server';

export function pauseOf(
  data: AccountData,
  now: Date,
  until = data.pausedUntil,
  since = data.pausedSince
): PauseState | null {
  if (!since) return null;
  const resumeAt = until ? new Date(until) : now;
  const waiting = data.posts.filter(
    ({ state, goesOutAt }) => state === 'scheduled' && goesOutAt! <= resumeAt.toISOString()
  ).length;
  return {
    since,
    until,
    waiting,
    firstAt: waiting > 0 ? inMinutes(5, resumeAt) : null,
    lastAt: waiting > 0 ? inMinutes(5 + (waiting - 1) * 30, resumeAt) : null,
  };
}

const dayOf = (date: Date) => {
  const { year, month, day } = toZoned(date, FIXTURE_TIME_ZONE);
  return [year, month, day].map((part) => String(part).padStart(2, '0')).join('-');
};

const isPausedAt = ({ pausedSince, pausedUntil }: AccountData, at: Date) =>
  pausedSince !== null && (pausedUntil === null || at < new Date(pausedUntil));

/** Automations that post every day at set times. That is enough to fill the page. */
function plannedRuns(data: AccountData, from: Date, days: number, now: Date): ComingItem[] {
  const ready = data.posts
    .filter(({ state, privateCopy }) => state === 'ready' && !privateCopy)
    .sort((a, b) => a.addedAt.localeCompare(b.addedAt));
  const runs: ComingItem[] = [];
  let taken = 0;
  for (let offset = 0; offset < days; offset++) {
    const { year, month, day } = toZoned(from, FIXTURE_TIME_ZONE);
    for (const automation of data.automations) {
      const { on, id, name, schedule, takes, audience, block, lateByUpTo } = automation;
      if (!on || schedule[0].days.length > 0) continue;
      for (const time of schedule[0].times ?? []) {
        const [hour, minute] = time.split(':').map(Number);
        const fields = { year, month, day: day + offset, hour, minute };
        const at = fromZoned(fields, FIXTURE_TIME_ZONE);
        if (at <= now) continue;
        const wanted = schedule[0].posts;
        const likely = ready.slice(taken, (taken += wanted));
        runs.push(
          aComingRun({
            at: at.toISOString(),
            automation: { id, name },
            lateByUpTo,
            audience: audience.type === 'everyone' ? null : { tiers: audience.tiers },
            wanted,
            available: likely.length,
            takes,
            likely:
              takes === 'random'
                ? []
                : likely
                    .slice(0, 6)
                    .map((post) => ({ id: post.id, title: post.title, picture: post.picture })),
            blocked: isPausedAt(data, at)
              ? { reason: 'paused', text: 'Skipped: posting is paused', fix: 'resume' }
              : likely.length > 0
                ? block
                : { reason: 'no_images', text: 'No images left by then', fix: 'add_images' },
          })
        );
      }
    }
  }
  return runs;
}

export function lastsOf(data: AccountData, now: Date): Lasts | null {
  const perDay = data.automations
    .filter(({ on, schedule }) => on && schedule[0].days.length === 0)
    .reduce((sum, { schedule: [line] }) => sum + line.posts * (line.times?.length ?? 0), 0);
  if (perDay === 0) return null;
  const left = data.posts.filter(({ state }) => state === 'ready').length;
  const days = Math.floor(left / perDay);
  return { left, perDay, until: days > 60 ? null : inDays(days, now) };
}

function comingUp(data: AccountData, fromDay: string | null, days: number, now: Date): ComingUp {
  const from = fromDay ? new Date(`${fromDay}T00:00:00+07:00`) : startOfDay(now, FIXTURE_TIME_ZONE);
  const to = startOfDay(from, FIXTURE_TIME_ZONE, days);
  const scheduled = data.posts
    .filter(({ state, goesOutAt }) => state === 'scheduled' && goesOutAt)
    .filter(({ goesOutAt }) => new Date(goesOutAt!) >= from && new Date(goesOutAt!) < to)
    .map((post): ComingItem => ({ type: 'post', at: post.goesOutAt!, post: toRow(post) }));
  if (data.pausedUntil) {
    let held = 0;
    for (const item of scheduled) {
      if (item.type !== 'post' || !isPausedAt(data, new Date(item.at))) continue;
      item.post.expectedAt = inMinutes(5 + held++ * 30, new Date(data.pausedUntil));
    }
  }
  return {
    from: dayOf(from),
    to: dayOf(startOfDay(from, FIXTURE_TIME_ZONE, days - 1)),
    items: [...scheduled, ...plannedRuns(data, from, days, now)].sort((a, b) =>
      a.at.localeCompare(b.at)
    ),
    waitingForHelper: data.posts.filter(({ state }) => state === 'waiting_helper').map(toRow),
    lasts: lastsOf(data, now),
    pause: pauseOf(data, now),
  };
}

function needsYou(data: AccountData): NeedsYou[] {
  const items: NeedsYou[] = [];
  const failed = data.posts.filter(({ state }) => state === 'failed');
  if (data.account.needsReconnect) items.push({ type: 'reconnect' });
  for (const post of failed.filter(({ problem }) => problem?.fix === 'answer')) {
    items.push({ type: 'may_be_live', post: toRow(post) });
  }
  for (const request of data.requests.filter(({ state }) => state === 'waiting')) {
    items.push({ type: 'request', request });
  }
  const groups = new Map<string, PostDetail[]>();
  for (const post of failed.filter(({ problem }) => problem && problem.fix !== 'answer')) {
    groups.set(post.problem!.group, [...(groups.get(post.problem!.group) ?? []), post]);
  }
  for (const [group, posts] of groups) {
    const { text, fix, field } = posts[0].problem!;
    const sample = posts.slice(0, 4).map(toRow);
    items.push({ type: 'failed', group, text, fix, field, ids: posts.map(({ id }) => id), sample });
  }
  for (const { id, name, on, block } of data.automations) {
    if (on && block) items.push({ type: 'automation', id, name, block });
  }
  const sales = data.sales.filter(({ state }) => state === 'failed').length;
  if (sales > 0) items.push({ type: 'sales_failed', count: sales });
  const review = data.posts.filter(({ state }) => state === 'review').length;
  if (review > 0) items.push({ type: 'review', count: review });
  return items;
}

export const homeRoutes: Routes = {
  'GET /home': ({ data, now, world }): Home => {
    const yesterday = inDays(-1, now);
    const wentOut = data.posts
      .filter(({ state, publishedAt }) => state === 'published' && publishedAt! > yesterday)
      .sort((a, b) => b.publishedAt!.localeCompare(a.publishedAt!));
    return {
      needsYou: needsYou(data),
      comingUp: comingUp(data, null, 14, now).items.slice(0, 5),
      lasts: lastsOf(data, now),
      wentOut: { total: wentOut.length, posts: wentOut.slice(0, 12).map(toRow) },
      week: Array.from({ length: 7 }, (_, index) => {
        const day = dayOf(new Date(inDays(index - 6, now)));
        const went = data.posts.filter(
          ({ state, publishedAt }) => state === 'published' && dayOf(new Date(publishedAt!)) === day
        );
        return { day, count: went.length };
      }),
      isNew: world.scenario === 'new' && data.posts.length === 0,
      missing: [],
    };
  },
  'GET /coming-up': ({ data, query, now }) =>
    comingUp(data, query.get('from'), Number(query.get('days') ?? 14), now),
  'GET /pause': ({ data, query, now }) =>
    pauseOf(data, now, query.get('until'), data.pausedSince ?? now.toISOString()),
  'PUT /pause': ({ data, body, now }) => {
    data.pausedSince ??= now.toISOString();
    data.pausedUntil = body.until;
    return pauseOf(data, now);
  },
  'DELETE /pause': ({ data, now }) => {
    data.pausedSince = null;
    data.pausedUntil = null;
    const overdue = data.posts.filter(
      ({ state, goesOutAt }) => state === 'scheduled' && goesOutAt! <= now.toISOString()
    );
    return {
      moved: overdue.map((post, index) => {
        const at = inMinutes(5 + index * 30, now);
        Object.assign(post, { goesOutAt: at, goesOutBy: at });
        return { id: post.id, at };
      }),
    };
  },
};
