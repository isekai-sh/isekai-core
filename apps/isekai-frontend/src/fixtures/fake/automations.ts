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
  AutomationBlock,
  AutomationInput,
  AutomationRow,
  ComingRun,
  RunRow,
} from '@isekai/shared/api';
import { automationProblems, automationSentence } from '@isekai/shared/automation-text';
import { spreadPosts } from '@isekai/shared/spread';
import {
  aComingRun,
  anAutomation,
  aRun,
  FIXTURE_TIME_ZONE,
  inDays,
  inMinutes,
  toRow,
} from '../rows';
import type { AccountData } from '../world';
import { lastsOf } from './home';
import { FakeError, notFound, type Context, type Routes } from './server';

const RUNS_PER_PAGE = 25;
/** So long a run that was asked for waits for the publisher. */
const PUBLISHER_MS = 5_000;

function find({ data, params }: Context): AutomationRow {
  const automation = data.automations.find(({ id }) => id === params.id);
  if (!automation) throw notFound();
  return automation;
}

function check(input: AutomationInput, saved?: AutomationRow): void {
  const fields = automationProblems(input, saved);
  const [message] = Object.values(fields);
  if (message) throw new FakeError(400, message, { fields });
}

const readyPosts = ({ posts }: AccountData) => posts.filter(({ state }) => state === 'ready');

/** Every planned time of the next 60 days, at most `count`. */
function nextTimes({ schedule }: AutomationInput, now: Date, count: number) {
  return schedule
    .flatMap(({ posts, times, everyMinutes, days }) => {
      const dates = times
        ? spreadPosts(count, times, days, now, [], FIXTURE_TIME_ZONE)
        : Array.from(
            { length: count },
            (_, index) => new Date(now.getTime() + (index + 1) * everyMinutes! * 60_000)
          );
      return dates.map((date) => ({ at: date.toISOString(), posts }));
    })
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(0, count);
}

function blockOf(data: AccountData, input: AutomationInput): AutomationBlock | null {
  if (data.account.needsReconnect) {
    return {
      reason: 'reconnect',
      text: 'Cannot post: DeviantArt must be reconnected',
      fix: 'reconnect',
    };
  }
  if (data.pausedSince) return { reason: 'paused', text: 'Posting is paused', fix: 'resume' };
  if (input.audience.type === 'subscribers') {
    return {
      reason: 'helper_silent',
      text: 'Cannot post: browser helper not seen for 6 days',
      fix: 'helper',
    };
  }
  if (readyPosts(data).length === 0) {
    return {
      reason: 'no_images',
      text: 'Cannot post: no Ready images are left',
      fix: 'add_images',
    };
  }
  return null;
}

/** An automation as the API answers it, with what follows from the rest of the account. */
function toAnswer({ data, now }: Context, automation: AutomationRow): AutomationRow {
  const [next] = nextTimes(automation, now, 1);
  const block = automation.on ? blockOf(data, automation) : null;
  return {
    ...automation,
    sentence: automationSentence(automation),
    nextAt: automation.on && block?.reason !== 'paused' ? (next?.at ?? null) : null,
    block,
    last: data.runs.find((run) => run.automation.id === automation.id) ?? null,
  };
}

/** Near enough for a picture of the page: they take one after the other. */
function comingRuns(data: AccountData, input: AutomationInput, now: Date): ComingRun[] {
  const ready = readyPosts(data);
  if (input.takes === 'newest') ready.reverse();
  const block = blockOf(data, input);
  let taken = 0;
  return nextTimes(input, now, 8).map(({ at, posts: wanted }) => {
    const likely = ready.slice(taken, taken + wanted);
    const available = Math.max(0, ready.length - taken);
    taken += wanted;
    return aComingRun({
      at,
      wanted,
      available,
      takes: input.takes,
      lateByUpTo: input.lateByUpTo,
      blocked: block,
      likely:
        input.takes === 'random'
          ? []
          : likely.slice(0, 6).map(({ id, title, picture }) => ({ id, title, picture })),
    });
  });
}

/** The publisher: what was asked for some seconds ago is done. */
function finishRuns(data: AccountData, now: Date): void {
  for (const run of data.runs) {
    const age = now.getTime() - new Date(run.plannedFor).getTime();
    if (run.outcome !== 'working' || age < PUBLISHER_MS) continue;
    const posts = readyPosts(data).slice(0, run.wanted);
    for (const post of posts) {
      Object.assign(post, {
        state: 'published',
        publishedAt: now.toISOString(),
        by: { type: 'automation', ...run.automation },
      });
    }
    Object.assign(run, {
      taken: posts.length,
      wentOut: posts.length,
      outcome: posts.length === run.wanted ? 'done' : posts.length > 0 ? 'partly' : 'nothing',
      reason:
        posts.length === run.wanted
          ? null
          : {
              code: 'no_images',
              text:
                posts.length > 0
                  ? `Only ${posts.length} of ${run.wanted} images were left.`
                  : 'No Ready images were left.',
            },
      sample: posts.slice(0, 4).map(toRow),
    } satisfies Partial<RunRow>);
  }
}

function copyName(data: AccountData, name: string): string {
  const plain = name.replace(/ \(copy(?: \d+)?\)$/, '');
  const isTaken = (wanted: string) => data.automations.some((other) => other.name === wanted);
  let copy = `${plain} (copy)`;
  for (let number = 2; isTaken(copy); number++) copy = `${plain} (copy ${number})`;
  return copy;
}

const nextVersion = ({ version }: AutomationRow) => String(Number(version) + 1);

export const automationRoutes: Routes = {
  'GET /automations': (context) => {
    finishRuns(context.data, context.now);
    return {
      automations: context.data.automations
        .map((automation) => toAnswer(context, automation))
        .sort(
          (a, b) => Number(b.on) - Number(a.on) || (a.nextAt ?? '9').localeCompare(b.nextAt ?? '9')
        ),
      lasts: lastsOf(context.data, context.now),
    };
  },
  'GET /automations/tiers': ({ data }) => ({
    tiers: data.automations.length > 0 ? ['Grande', 'Tall'] : [],
  }),
  'GET /automations/:id': (context) => toAnswer(context, find(context)),
  'POST /automations': (context) => {
    const { data, body, world } = context;
    check(body);
    const automation = anAutomation({
      ...body,
      id: `automation-new-${++world.counter}`,
      last: null,
    });
    data.automations.push(automation);
    return toAnswer(context, automation);
  },
  'PUT /automations/:id': (context) => {
    const automation = find(context);
    const { version, ...input } = context.body;
    if (version !== automation.version) {
      throw new FakeError(409, 'It was changed elsewhere.', {
        code: 'changed',
        automation: toAnswer(context, automation),
      });
    }
    check(input, automation);
    Object.assign(automation, input, { notice: null, version: nextVersion(automation) });
    return toAnswer(context, automation);
  },
  'DELETE /automations/:id': (context) => {
    const { data } = context;
    const automation = find(context);
    data.automations = data.automations.filter((other) => other !== automation);
    data.runs = data.runs.filter((run) => run.automation.id !== automation.id);
    return undefined;
  },
  'POST /automations/:id/state': (context) => {
    const automation = find(context);
    const { on } = context.body;
    if (on !== automation.on) {
      if (on) check({ ...automation, on });
      Object.assign(automation, { on, version: nextVersion(automation) });
      if (on) automation.notice = null;
    }
    return toAnswer(context, automation);
  },
  'POST /automations/:id/duplicate': (context) => {
    const { data, world } = context;
    const source = find(context);
    const copy = anAutomation({
      ...structuredClone(source),
      id: `automation-new-${++world.counter}`,
      name: copyName(data, source.name),
      on: false,
      notice: null,
    });
    data.automations.push(copy);
    return toAnswer(context, copy);
  },
  'POST /automations/:id/dismiss-notice': (context) =>
    toAnswer(context, Object.assign(find(context), { notice: null })),
  'POST /automations/:id/run': (context) => {
    const { data, body, world, now } = context;
    const { id, name, on } = find(context);
    if (!on) throw new FakeError(409, 'Turn it on first.');
    if (data.pausedSince) {
      throw new FakeError(409, 'Posting is paused. Resume it first.', { code: 'posting_paused' });
    }
    const run = aRun({
      id: `run-new-${++world.counter}`,
      automation: { id, name },
      plannedFor: now.toISOString(),
      wanted: body.posts,
      taken: 0,
      wentOut: 0,
      outcome: 'working',
      manual: true,
      sample: [],
    });
    data.runs.unshift(run);
    return { runId: run.id };
  },
  'POST /automations/preview': ({ data, body, now }) => {
    const left = readyPosts(data).length;
    const week = nextTimes(body, now, 200).filter(({ at }) => at < inDays(7, now));
    const perDay = week.reduce((sum, { posts }) => sum + posts, 0) / 7;
    return {
      sentence: automationSentence(body),
      runs: comingRuns(data, body, now),
      lasts: {
        left,
        perDay,
        until: left > 0 && left / perDay < 60 ? inMinutes((left / perDay) * 24 * 60, now) : null,
      },
      sharedWith: data.automations.filter(({ on, id }) => on && id !== body.id).length,
    };
  },

  'GET /history': ({ data, query, now }) => {
    finishRuns(data, now);
    const start = Number(query.get('cursor') ?? 0);
    const runs = data.runs.filter(
      ({ automation, outcome }) =>
        (!query.get('automation') || automation.id === query.get('automation')) &&
        (!query.get('problems') || !['done', 'working'].includes(outcome))
    );
    const end = start + RUNS_PER_PAGE;
    return { items: runs.slice(start, end), next: end < runs.length ? String(end) : null };
  },
  'GET /history/:id': ({ data, params }) => {
    const run = data.runs.find(({ id }) => id === params.id);
    if (!run) throw notFound();
    const ids = new Set(run.sample.map(({ id }) => id));
    return { ...run, posts: data.posts.filter(({ id }) => ids.has(id)).map(toRow) };
  },
};
