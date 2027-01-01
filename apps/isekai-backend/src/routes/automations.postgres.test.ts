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
 * Schedules as the API stores and shows them, on a real Postgres, with a fixed clock.
 * Needs an empty, migrated database:
 *   INTEGRATION_DATABASE_URL=postgresql://... \
 *     pnpm --filter isekai-backend exec vitest run automations.postgres
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockRequest, createMockResponse } from '../test-helpers/express-mock.js';

const databaseUrl = vi.hoisted(() => {
  const url = process.env.INTEGRATION_DATABASE_URL;
  if (url) Object.assign(process.env, { DATABASE_URL: url, TZ: 'Asia/Jakarta' });
  return url;
});

const MINUTE = 60_000;

describe.skipIf(!databaseUrl)('automation schedules', () => {
  let prisma: any;
  let routers: Record<string, any>;
  let user: any;

  async function call(router: string, method: string, path: string, request: object = {}) {
    const { route } = routers[router].stack.find(
      (layer: any) => layer.route?.path === path && layer.route.methods[method]
    );
    const res = createMockResponse();
    await route.stack.at(-1).handle(createMockRequest({ user, ...request }), res);
    return vi.mocked(res.json).mock.calls[0]?.[0] as any;
  }

  const addRule = async (automationId: string, rule: object) =>
    (await call('rules', 'post', '/', { body: { automationId, ...rule } })).rule;
  const addAutomation = (fields: object = {}) =>
    prisma.automation.create({
      data: { userId: 'artist', name: 'Daily', draftSelectionMethod: 'fifo', ...fields },
    });
  const toggle = (id: string) => call('automations', 'post', '/:id/toggle', { params: { id } });
  const listed = async () => (await call('automations', 'get', '/')).automations;
  const upcoming = async (limit: number) =>
    (await call('automations', 'get', '/upcoming', { query: { limit: String(limit) } })).runs;

  async function addDrafts(count: number) {
    for (let index = 0; index < count; index++) {
      await prisma.deviation.create({
        data: {
          userId: 'artist',
          title: 'Draft',
          files: {
            create: {
              originalFilename: 'a.png',
              storageKey: 'a',
              storageUrl: 'a',
              mimeType: 'image/png',
              fileSize: 1,
            },
          },
        },
      });
    }
  }

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    ({ prisma } = await import('../db/index.js'));
    routers = {
      automations: (await import('./automations.js')).automationsRouter,
      rules: (await import('./automation-schedule-rules.js')).automationScheduleRulesRouter,
    };
  });

  beforeEach(async () => {
    vi.setSystemTime(new Date('2027-01-01T00:00:00Z')); // Friday, 07:00 WIB
    await prisma.$executeRawUnsafe('TRUNCATE users, deviations, automations CASCADE');
    user = await prisma.user.create({
      data: {
        id: 'artist',
        deviantartId: 'artist',
        username: 'artist',
        accessToken: 'x',
        refreshToken: 'x',
        tokenExpiresAt: new Date(),
        refreshTokenExpiresAt: new Date(),
      },
    });
  });

  afterAll(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE users, deviations, automations CASCADE');
    await prisma.$disconnect();
    vi.useRealTimers();
  });

  it('stores no weekdays as every day, on a new rule and when they are cleared', async () => {
    const { id } = await addAutomation({ enabled: true });
    const isEveryDay = async (ruleId: string) => {
      const [row] = await prisma.$queryRaw`
        SELECT days_of_week IS NULL AS result FROM automation_schedule_rules WHERE id = ${ruleId}`;
      return row.result;
    };
    const created = await addRule(id, { type: 'fixed_time', timeOfDay: '11:00', daysOfWeek: [] });
    expect(await isEveryDay(created.id)).toBe(true);

    const monday = await addRule(id, {
      type: 'fixed_time',
      timeOfDay: '11:00',
      daysOfWeek: ['monday'],
    });
    expect(monday.nextRunAt).toBe('2027-01-04T04:00:00.000Z');
    const { rule } = await call('rules', 'patch', '/:id', {
      params: { id: monday.id },
      body: { daysOfWeek: [] },
    });
    expect(await isEveryDay(monday.id)).toBe(true);
    expect(rule.nextRunAt).toBe('2027-01-01T04:00:00.000Z');
  });

  it('shows the next run only while the automation is on', async () => {
    const { id } = await addAutomation();
    await addRule(id, { type: 'fixed_time', timeOfDay: '11:00' });
    expect(await listed()).toMatchObject([{ nextRunAt: null }]);

    // Off over the time of a run: switching it on does not make up for it
    vi.setSystemTime(new Date('2027-01-01T05:00:00Z'));
    await toggle(id);
    expect(await listed()).toMatchObject([{ nextRunAt: '2027-01-02T04:00:00.000Z' }]);

    user = await prisma.user.update({
      where: { id: 'artist' },
      data: { deviantArtAuthState: 'reauth_required' },
    });
    expect(await listed()).toMatchObject([{ nextRunAt: null }]);
    expect(await upcoming(5)).toEqual([]);
  });

  it('keeps the next run when only the number of posts changes', async () => {
    const { id } = await addAutomation({ enabled: true });
    const rule = await addRule(id, {
      type: 'fixed_interval',
      intervalMinutes: 60,
      deviationsPerInterval: 1,
    });
    vi.setSystemTime(Date.now() + 30 * MINUTE);
    const change = (body: object) =>
      call('rules', 'patch', '/:id', { params: { id: rule.id }, body }).then(
        (response) => response.rule.nextRunAt
      );
    expect(await change({ deviationsPerInterval: 4 })).toBe('2027-01-01T01:00:00.000Z');
    expect(await change({ intervalMinutes: 120 })).toBe('2027-01-01T02:30:00.000Z');
  });

  it('can edit and delete an automation whose run crashed over 5 minutes ago', async () => {
    const lock = (minutes: number) => ({
      isExecuting: true,
      lastExecutionLock: new Date(Date.now() - minutes * MINUTE),
    });
    const change = (method: string, id: string) =>
      call('automations', method, '/:id', { params: { id }, body: { name: 'New' } });
    const running = await addAutomation(lock(4));
    await expect(change('patch', running.id)).rejects.toThrow('while it is executing');
    await expect(change('delete', running.id)).rejects.toThrow('while it is executing');

    const crashed = await addAutomation(lock(6));
    expect((await change('patch', crashed.id)).automation.name).toBe('New');
    await change('delete', crashed.id);
    expect(await prisma.automation.count()).toBe(1);
  });

  it('lists the coming runs of all automations with the drafts that are left for each', async () => {
    await addDrafts(3);
    const posts = await addAutomation({ enabled: true });
    const daily = await addRule(posts.id, {
      type: 'fixed_time',
      timeOfDay: '11:00',
      deviationsPerInterval: 2,
    });
    const subscription = await addAutomation({
      enabled: true,
      kind: 'subscription',
      subscriptionTierName: 'Gold',
      subscriptionTargetTierNames: ['Gold'],
    });
    const friday = await addRule(subscription.id, {
      type: 'fixed_time',
      timeOfDay: '18:00',
      daysOfWeek: ['friday'],
    });
    expect(await upcoming(4)).toEqual([
      {
        automationId: posts.id,
        ruleId: daily.id,
        runAt: '2027-01-01T04:00:00.000Z',
        posts: 2,
        ready: 2,
      },
      {
        automationId: subscription.id,
        ruleId: friday.id,
        runAt: '2027-01-01T11:00:00.000Z',
        posts: 1,
        ready: 1,
      },
      {
        automationId: posts.id,
        ruleId: daily.id,
        runAt: '2027-01-02T04:00:00.000Z',
        posts: 2,
        ready: 0,
      },
      {
        automationId: posts.id,
        ruleId: daily.id,
        runAt: '2027-01-03T04:00:00.000Z',
        posts: 2,
        ready: 0,
      },
    ]);
  });
});
