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

import type { AutomationInput, ComingRun } from '@isekai/shared/api';
import { automationSentence } from '@isekai/shared/automation-text';
import { aComingRun, anAutomation, aRun, inMinutes, toRow } from '../rows';
import type { AccountData } from '../world';
import { FakeError, notFound, type Context, type Routes } from './server';

function one({ data, params }: Context) {
  const automation = data.automations.find(({ id }) => id === params.id);
  if (!automation) throw notFound();
  return automation;
}

function check(input: AutomationInput): void {
  const fields: Record<string, string> = {};
  if (!input.name?.trim()) fields.name = 'Enter a name';
  if (!input.schedule?.length) fields.schedule = 'Add a time';
  if (input.audience.type === 'subscribers' && input.audience.tiers.length === 0) {
    fields['audience.tiers'] = 'Name a tier';
  }
  const [message] = Object.values(fields);
  if (message) throw new FakeError(400, message, { fields });
}

/** Near enough for a picture of the page */
function nextRuns(data: AccountData, input: AutomationInput, now: Date, count: number) {
  const ready = data.posts.filter(({ state }) => state === 'ready');
  const wanted = input.schedule[0]?.posts ?? 1;
  return Array.from({ length: count }, (_, index): ComingRun => {
    const likely = ready.slice(index * wanted, (index + 1) * wanted);
    return aComingRun({
      at: inMinutes(60 + index * 300, now),
      wanted,
      available: likely.length,
      takes: input.takes,
      lateByUpTo: input.lateByUpTo,
      likely:
        input.takes === 'random'
          ? []
          : likely.slice(0, 6).map(({ id, title, picture }) => ({ id, title, picture })),
    });
  });
}

export const automationRoutes: Routes = {
  'GET /automations': ({ data }) => ({
    automations: data.automations
      .map((automation) => ({
        ...automation,
        last: data.runs.find((run) => run.automation.id === automation.id) ?? null,
      }))
      .sort(
        (a, b) => Number(b.on) - Number(a.on) || (a.nextAt ?? '9').localeCompare(b.nextAt ?? '9')
      ),
  }),
  'GET /automations/tiers': () => ({ tiers: ['Tall', 'Grande'] }),
  'GET /automations/:id': (context) => one(context),
  'POST /automations': ({ data, body, world, now }) => {
    check(body);
    const automation = anAutomation({
      ...body,
      id: `automation-new-${++world.counter}`,
      sentence: automationSentence(body),
      nextAt: body.on ? inMinutes(60, now) : null,
      last: null,
    });
    data.automations.push(automation);
    return automation;
  },
  'PUT /automations/:id': (context) => {
    const automation = one(context);
    const { version, ...input } = context.body;
    if (version !== automation.version) {
      throw new FakeError(409, 'It was changed elsewhere.', { code: 'changed', automation });
    }
    check(input);
    return Object.assign(automation, input, {
      sentence: automationSentence(input),
      nextAt: input.on ? (automation.nextAt ?? inMinutes(60, context.now)) : null,
      notice: null,
      version: String(Number(version) + 1),
    });
  },
  'DELETE /automations/:id': (context) => {
    const automation = one(context);
    context.data.automations = context.data.automations.filter((other) => other !== automation);
    return undefined;
  },
  'POST /automations/:id/state': (context) => {
    const { on } = context.body;
    return Object.assign(one(context), { on, nextAt: on ? inMinutes(60, context.now) : null });
  },
  'POST /automations/:id/duplicate': (context) => {
    const { data, world } = context;
    const source = one(context);
    const copy = anAutomation({
      ...structuredClone(source),
      id: `automation-new-${++world.counter}`,
      name: `${source.name} (copy)`,
      on: false,
      nextAt: null,
      last: null,
      notice: null,
    });
    data.automations.push(copy);
    return copy;
  },
  'POST /automations/:id/dismiss-notice': (context) =>
    Object.assign(one(context), { notice: null }),
  'POST /automations/:id/run': (context) => {
    const { data, body, world, now } = context;
    const { id, name, on } = one(context);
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
  'POST /automations/preview': ({ data, body, now }) => ({
    sentence: automationSentence(body),
    runs: nextRuns(data, body, now, 8),
    lasts: {
      left: data.posts.filter(({ state }) => state === 'ready').length,
      perDay: 3,
      until: null,
    },
    sharedWith: data.automations.filter(({ on, id }) => on && id !== body.id).length,
  }),

  'GET /history': ({ data, query }) => ({
    items: data.runs.filter(
      ({ automation, outcome }) =>
        (!query.get('automation') || automation.id === query.get('automation')) &&
        (!query.get('problems') || !['done', 'working'].includes(outcome))
    ),
    next: null,
  }),
  'GET /history/:id': ({ data, params }) => {
    const run = data.runs.find(({ id }) => id === params.id);
    if (!run) throw notFound();
    const ids = new Set(run.sample.map(({ id }) => id));
    return { ...run, posts: data.posts.filter(({ id }) => ids.has(id)).map(toRow) };
  },
};
