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
 * Automations and their history as the app uses them: over HTTP, on a real Postgres, with a fixed
 * clock. The forecast, the pause and the rows of posts have their own tests and are replaced.
 * Needs an empty, migrated database:
 *   INTEGRATION_DATABASE_URL=postgresql://... \
 *     pnpm --filter isekai-backend exec vitest run automations.postgres
 */
import 'express-async-errors';
import type { Server } from 'node:http';
import type { AutomationInput, AutomationRow } from '@isekai/shared/api';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const databaseUrl = vi.hoisted(() => {
  const url = process.env.INTEGRATION_DATABASE_URL;
  if (url) Object.assign(process.env, { DATABASE_URL: url, TZ: 'Asia/Jakarta' });
  return url;
});

const other = vi.hoisted(() => ({
  statuses: new Map<string, object>(),
  preview: vi.fn(async (_userId: string, _input: object) => ({
    runs: [],
    lasts: null,
    sharedWith: 2,
  })),
  assertNotPaused: vi.fn(async () => {}),
}));
vi.mock('../lib/forecast.js', () => ({
  automationStatuses: async () => other.statuses,
  readyLasts: async () => ({ left: 7, perDay: 2, until: null }),
  previewAutomation: other.preview,
}));
vi.mock('../lib/pause.js', () => ({ assertNotPaused: other.assertNotPaused }));
vi.mock('../lib/post-row.js', async () => {
  const { prisma } = await import('../db/index.js');
  const find = (query: object) => prisma.deviation.findMany({ ...query, select: { id: true } });
  return {
    tabWhere: (userId: string, tab: 'published' | 'failed' | 'coming') => ({
      userId,
      status: tab === 'coming' ? 'scheduled' : tab,
    }),
    postRowsByIds: async (userId: string, ids: string[]) => {
      const rows = await find({ where: { userId, id: { in: ids } } });
      return ids.flatMap((id) => rows.find((row) => row.id === id) ?? []);
    },
    findPostRows: async (userId: string, { where, ...query }: any) =>
      find({ ...query, where: { AND: [{ userId }, where] } }),
  };
});

const MINUTE = 60_000;
const NOW = '2027-01-01T00:00:00Z'; // Friday, 07:00 in Jakarta

describe.skipIf(!databaseUrl)('automations', () => {
  let prisma: any;
  let server: Server;
  let url: string;

  async function call(method: string, path: string, body?: object, userId = 'artist') {
    const response = await fetch(url + path, {
      method,
      headers: { 'Content-Type': 'application/json', 'x-user': userId },
      body: body && JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : undefined };
  }
  const open = async (id: string): Promise<AutomationRow> =>
    (await call('GET', `/automations/${id}`)).body;
  const save = (row: AutomationRow, changes: Partial<AutomationInput> = {}) =>
    call('PUT', `/automations/${row.id}`, { ...row, ...changes });

  const input = (changes: Partial<AutomationInput> = {}): AutomationInput => ({
    name: 'Daily gallery',
    on: true,
    schedule: [{ posts: 1, times: ['10:30', '15:30'], days: [] }],
    audience: { type: 'everyone' },
    takes: 'oldest',
    lateByUpTo: 0,
    privateOnly: false,
    savedPriceId: null,
    fillIn: {},
    always: {},
    ...changes,
  });
  const create = async (changes: Partial<AutomationInput> = {}): Promise<AutomationRow> => {
    const { status, body } = await call('POST', '/automations', input(changes));
    expect(body.message).toBeUndefined();
    expect(status).toBe(201);
    return body;
  };
  /** One of an older version. */
  const old = (fields: object = {}) =>
    prisma.automation.create({
      data: { userId: 'artist', name: 'Old', draftSelectionMethod: 'fifo', ...fields },
    });
  const at = (timeOfDay: string, fields: object = {}) => ({
    type: 'fixed_time',
    timeOfDay,
    ...fields,
  });

  /** Everything that is saved of an automation. */
  const stored = (id: string) =>
    prisma.automation.findUnique({
      where: { id },
      include: {
        scheduleRules: { orderBy: { id: 'asc' } },
        defaultValues: { orderBy: { fieldName: 'asc' } },
      },
    });
  const nextRuns = async (id: string) =>
    Object.fromEntries(
      (await stored(id)).scheduleRules.map((rule: any) => [
        rule.timeOfDay ?? rule.intervalMinutes,
        rule.nextRunAt?.toISOString(),
      ])
    );
  const price = (fields: object = {}) =>
    prisma.pricePreset.create({ data: { userId: 'artist', name: 'P', price: 2500, ...fields } });
  const post = (fields: object = {}) =>
    prisma.deviation.create({ data: { userId: 'artist', title: 'A picture', ...fields } });

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    ({ prisma } = await import('../db/index.js'));
    const { automationsRouter } = await import('./automations.js');
    const { historyRouter } = await import('./history.js');
    const { errorHandler } = await import('../middleware/error.js');
    const app = express();
    app.use(express.json(), (req, _res, next) => {
      req.user = { id: req.headers['x-user'] } as any;
      next();
    });
    app.use('/automations', automationsRouter);
    app.use('/history', historyRouter);
    app.use(errorHandler);
    await new Promise<void>((resolve) => (server = app.listen(0, '127.0.0.1', resolve)));
    url = `http://127.0.0.1:${(server.address() as any).port}`;
  });

  const clear = () =>
    prisma.$executeRawUnsafe('TRUNCATE users, deviations, automations, price_presets CASCADE');

  beforeEach(async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.setSystemTime(new Date(NOW));
    other.statuses.clear();
    other.assertNotPaused.mockReset();
    await clear();
    for (const id of ['artist', 'someone']) {
      await prisma.user.create({
        data: {
          id,
          deviantartId: id,
          username: id,
          accessToken: 'x',
          refreshToken: 'x',
          tokenExpiresAt: new Date(),
          refreshTokenExpiresAt: new Date(),
        },
      });
    }
  });

  afterAll(async () => {
    await clear();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await prisma.$disconnect();
    vi.useRealTimers();
  });

  describe('opening and saving without a change', () => {
    const everyKind: [string, () => Promise<object> | object][] = [
      ['the simplest', () => ({ scheduleRules: { create: [at('11:00')] } })],
      ['one without times', () => ({})],
      ['a time of one digit', () => ({ scheduleRules: { create: [at('9:05')] } })],
      [
        'days in another order, and all seven',
        () => ({
          scheduleRules: {
            create: [
              at('11:00', { daysOfWeek: ['sunday', 'friday', 'monday'] }),
              at('12:00', {
                daysOfWeek: [
                  ...['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'],
                ],
              }),
              at('13:00', { daysOfWeek: [] }),
            ],
          },
        }),
      ],
      [
        'a short interval and one that is switched off',
        () => ({
          enabled: true,
          scheduleRules: {
            create: [
              { type: 'fixed_interval', intervalMinutes: 5, deviationsPerInterval: 3 },
              at('11:00', { enabled: false, deviationsPerInterval: 7 }),
            ],
          },
        }),
      ],
      [
        'the same time twice, and 30 times',
        () => ({
          scheduleRules: {
            create: [
              at('00:00'),
              ...Array.from({ length: 30 }, (_, index) =>
                at(`${String(index % 24).padStart(2, '0')}:${index < 24 ? '00' : '30'}`)
              ),
            ],
          },
        }),
      ],
      [
        'times made from a daily number',
        () => ({
          scheduleRules: {
            create: ['10:30', '15:30', '20:30'].map((time) =>
              at(time, { dailyQuota: 4, deviationsPerInterval: time === '20:30' ? 2 : 1 })
            ),
          },
        }),
      ],
      [
        'an odd delay, and values the app does not know',
        () => ({
          jitterMinSeconds: 45,
          jitterMaxSeconds: 400,
          stashOnlyByDefault: true,
          draftSelectionMethod: 'random',
          scheduleRules: { create: [at('11:00')] },
          defaultValues: {
            create: [
              { fieldName: 'categoryPath', value: 'digitalart' },
              { fieldName: 'matureLevel', value: 'very' },
              { fieldName: 'tags', value: ['a', 'b'], applyIfEmpty: false },
              { fieldName: 'galleryIds', value: ['f1'] },
              { fieldName: 'displayResolution', value: 3 },
              { fieldName: 'isMature', value: false, applyIfEmpty: false },
              { fieldName: 'noAi', value: true },
            ],
          },
        }),
      ],
      [
        'subscribers of several tiers',
        () => ({
          kind: 'subscription',
          subscriptionTierId: 'tier-7',
          subscriptionTierName: 'Tall',
          subscriptionTargetTierNames: ['Grande', 'Tall'],
          scheduleRules: { create: [at('11:00', { deviationsPerInterval: 5 })] },
        }),
      ],
      [
        'sales',
        async () => ({
          autoAddToSaleQueue: true,
          saleQueuePresetId: (await price()).id,
          scheduleRules: { create: [at('11:00')] },
        }),
      ],
      [
        'a price that is not used',
        async () => ({
          saleQueuePresetId: (await price()).id,
          scheduleRules: { create: [at('11:00')] },
        }),
      ],
    ];

    it.each(everyKind)('changes nothing: %s', async (_name, fields) => {
      const { id } = await old(await fields());
      const before = await stored(id);
      vi.setSystemTime(Date.now() + 90 * MINUTE);
      const row = await open(id);
      const saved = await save(row);
      expect(saved.status).toBe(200);
      expect(saved.body).toEqual(row);
      expect(await stored(id)).toEqual(before);
    });
  });

  describe('saving', () => {
    it('creates an automation with everything in one request', async () => {
      const { id: savedPriceId } = await price();
      const wanted = input({
        savedPriceId,
        lateByUpTo: 15,
        takes: 'newest',
        schedule: [
          { posts: 2, times: ['18:00', '9:30'], days: ['friday', 'monday'] },
          { posts: 1, everyMinutes: 120, days: [] },
        ],
        fillIn: {
          description: { value: 'Hello', replace: false },
          folderIds: { value: ['f1'], replace: true },
        },
        always: { allowDownload: false, isMature: true },
      });
      const row = await create(wanted);
      expect(row).toMatchObject({
        ...wanted,
        schedule: [
          { posts: 2, times: ['09:30', '18:00'], days: ['monday', 'friday'] },
          { posts: 1, everyMinutes: 120, days: [] },
        ],
        sentence: expect.stringContaining('4 posts every Monday and Friday, 2 each at 09:30'),
        last: null,
        notice: null,
      });
      expect(await stored(row.id)).toMatchObject({
        enabled: true,
        draftSelectionMethod: 'lifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 900,
        autoAddToSaleQueue: true,
        subscriptionDryRun: false,
        defaultValues: [
          { fieldName: 'allowFreeDownload', value: false, applyIfEmpty: false },
          { fieldName: 'description', value: 'Hello', applyIfEmpty: true },
          { fieldName: 'galleryIds', value: ['f1'], applyIfEmpty: false },
          { fieldName: 'isMature', value: true, applyIfEmpty: false },
        ],
      });
      expect(await nextRuns(row.id)).toEqual({
        '09:30': '2027-01-01T02:30:00.000Z',
        '18:00': '2027-01-01T11:00:00.000Z',
        120: '2027-01-01T02:00:00.000Z',
      });
    });

    it('keeps the next run of every time that stays, and starts the others in the future', async () => {
      const row = await create({
        schedule: [
          { posts: 1, times: ['08:00', '10:30', '20:30'], days: [] },
          { posts: 1, everyMinutes: 120, days: [] },
        ],
      });
      const before = await stored(row.id);
      const byTime = (rules: any[], key: unknown) =>
        rules.find((rule) => [rule.timeOfDay, rule.intervalMinutes].includes(key));
      // 08:30: the time of 08:00 is over and waits for the publisher
      vi.setSystemTime(new Date('2027-01-01T01:30:00Z'));
      const saved = await save(row, {
        schedule: [
          { posts: 1, times: ['08:00', '08:15'], days: [] },
          { posts: 3, times: ['20:30'], days: [] },
          { posts: 4, everyMinutes: 120, days: [] },
        ],
      });
      expect(saved.status).toBe(200);
      const { scheduleRules } = await stored(row.id);
      expect(byTime(scheduleRules, '08:00')).toEqual(byTime(before.scheduleRules, '08:00'));
      for (const key of ['20:30', 120]) {
        const {
          deviationsPerInterval: _posts,
          updatedAt: _at,
          ...same
        } = byTime(before.scheduleRules, key);
        expect(byTime(scheduleRules, key)).toMatchObject(same);
      }
      expect(byTime(scheduleRules, '20:30').deviationsPerInterval).toBe(3);
      expect(byTime(scheduleRules, '08:15').nextRunAt).toEqual(new Date('2027-01-02T01:15:00Z'));
      expect(scheduleRules).toHaveLength(4);
    });

    it('keeps rules that are switched off and values the app does not know', async () => {
      const { id } = await old({
        scheduleRules: { create: [at('11:00'), at('12:00', { enabled: false })] },
        defaultValues: {
          create: [
            { fieldName: 'categoryPath', value: 'digitalart' },
            { fieldName: 'tags', value: ['a'] },
          ],
        },
      });
      const row = await open(id);
      expect(row.schedule).toEqual([{ posts: 1, days: [], times: ['11:00'] }]);
      await save(row, { schedule: [{ posts: 1, days: [], times: ['13:00'] }], fillIn: {} });
      expect(await stored(id)).toMatchObject({
        scheduleRules: expect.arrayContaining([
          expect.objectContaining({ timeOfDay: '12:00', enabled: false }),
          expect.objectContaining({ timeOfDay: '13:00' }),
        ]),
        defaultValues: [{ fieldName: 'categoryPath', value: 'digitalart' }],
      });
    });

    it('saves all of it or nothing, and says which field is wrong', async () => {
      const row = await create();
      const before = await stored(row.id);
      const gone = await price({ archivedAt: new Date() });
      const foreign = await price({ userId: 'someone' });
      for (const savedPriceId of [gone.id, foreign.id, 'nothing']) {
        const refused = await save(row, { name: 'New', savedPriceId });
        expect(refused).toMatchObject({
          status: 400,
          body: { fields: { savedPriceId: expect.stringContaining('deleted') } },
        });
      }
      const refused = await save(row, {
        name: '',
        schedule: [{ posts: 1, times: ['10:30', '25:00'], days: [] }],
      });
      expect(refused).toMatchObject({
        status: 400,
        body: {
          message: 'Enter a name',
          fields: { name: 'Enter a name', 'schedule.0.times.1': 'Enter a time such as 19:30' },
        },
      });
      expect(await stored(row.id)).toEqual(before);
    });

    it('refuses to overwrite what somebody else saved, and sends that', async () => {
      const row = await create();
      const first = await save(row, { name: 'First' });
      const second = await save(row, { name: 'Second' });
      expect(second).toMatchObject({
        status: 409,
        body: { code: 'changed', automation: { name: 'First', version: first.body.version } },
      });
      expect((await open(row.id)).name).toBe('First');
      // Sent again because the answer was lost
      expect((await save(row, { name: 'First' })).status).toBe(200);
      expect((await save(second.body.automation, { name: 'Second' })).body.name).toBe('Second');
    });

    it('can be saved after a run that took place while the page was open', async () => {
      const row = await create();
      await prisma.automation.update({
        where: { id: row.id },
        data: { isExecuting: true, lastExecutionLock: new Date() },
      });
      expect(await save(row, { name: 'New' })).toMatchObject({
        status: 409,
        body: { code: 'automation_busy' },
      });
      expect((await call('DELETE', `/automations/${row.id}`)).body.code).toBe('automation_busy');
      // Stopping it has to work at any time
      expect((await call('POST', `/automations/${row.id}/state`, { on: false })).body.on).toBe(
        false
      );
      await call('POST', `/automations/${row.id}/state`, { on: true });

      // A crashed run holds it for 5 minutes at most
      vi.setSystemTime(Date.now() + 6 * MINUTE);
      expect((await save(row, { name: 'New' })).status).toBe(200);
      expect((await call('DELETE', `/automations/${row.id}`)).status).toBe(204);
      expect((await call('GET', `/automations/${row.id}`)).status).toBe(404);
    });

    it('keeps the main tier while it is used, because jobs refer to it', async () => {
      const { id } = await old({
        kind: 'subscription',
        subscriptionTierId: 'tier-7',
        subscriptionTierName: 'Tall',
        subscriptionTargetTierNames: ['Tall'],
        scheduleRules: { create: [at('11:00')] },
      });
      const change = async (tiers: string[]) => {
        await save(await open(id), { audience: { type: 'subscribers', tiers } });
        return stored(id);
      };
      expect(await change(['Grande', 'Tall'])).toMatchObject({
        subscriptionTierId: 'tier-7',
        subscriptionTierName: 'Tall',
        subscriptionTargetTierNames: ['Grande', 'Tall'],
      });
      expect(await change(['Grande'])).toMatchObject({
        subscriptionTierId: null,
        subscriptionTierName: 'Grande',
        subscriptionTargetTierNames: ['Grande'],
      });
      await save(await open(id), { audience: { type: 'everyone' } });
      expect(await stored(id)).toMatchObject({ kind: 'publishing', subscriptionTierName: null });
    });

    it('removes the notice, and so does Dismiss', async () => {
      const { id } = await old({ notice: 'Changed', scheduleRules: { create: [at('11:00')] } });
      const row = await open(id);
      expect(row.notice).toBe('Changed');
      expect((await save(row)).body.notice).toBeNull();
      await prisma.automation.update({ where: { id }, data: { notice: 'Changed' } });
      expect((await call('POST', `/automations/${id}/dismiss-notice`)).body.notice).toBeNull();
      expect((await stored(id)).notice).toBeNull();
    });
  });

  describe('on and off', () => {
    const turn = (id: string, on: unknown) =>
      call('POST', `/automations/${id}/state`, { on } as any);

    it('sets what was asked for, so a page that is out of date turns nothing off', async () => {
      const row = await create({ on: false });
      expect((await turn(row.id, true)).body).toMatchObject({ id: row.id, on: true });
      const before = await stored(row.id);
      expect((await turn(row.id, true)).body.on).toBe(true);
      expect(await stored(row.id)).toEqual(before);
      expect((await turn(row.id, undefined)).status).toBe(400);
      expect((await turn(row.id, false)).body.on).toBe(false);
    });

    it('does not make up for what it missed while it was off', async () => {
      const row = await create({ on: false });
      vi.setSystemTime(new Date('2027-01-01T05:00:00Z')); // 12:00
      await turn(row.id, true);
      expect(await nextRuns(row.id)).toEqual({
        '10:30': '2027-01-02T03:30:00.000Z',
        '15:30': '2027-01-01T08:30:00.000Z',
      });
    });

    it('is not turned on without times', async () => {
      const empty = await old();
      expect(await turn(empty.id, true)).toMatchObject({
        status: 400,
        body: { message: 'Add a time' },
      });
      expect(await prisma.automation.count({ where: { enabled: true } })).toBe(0);
    });
  });

  it('a duplicate equals its source and is off', async () => {
    const source = await old({
      name: 'Evening',
      enabled: true,
      description: 'Text',
      color: '#123456',
      kind: 'publishing',
      stashOnlyByDefault: true,
      draftSelectionMethod: 'random',
      jitterMinSeconds: 45,
      jitterMaxSeconds: 400,
      autoAddToSaleQueue: true,
      saleQueuePresetId: (await price()).id,
      notice: 'Changed',
      runNowPosts: 3,
      scheduleRules: {
        create: [
          at('20:30', { deviationsPerInterval: 2, daysOfWeek: ['friday'], priority: 1 }),
          at('10:30', { deviationsPerInterval: 1, dailyQuota: 4 }),
          at('11:00', { enabled: false }),
          { type: 'fixed_interval', intervalMinutes: 60, deviationsPerInterval: 1 },
        ],
      },
      defaultValues: {
        create: [
          { fieldName: 'categoryPath', value: 'digitalart' },
          { fieldName: 'tags', value: ['a'], applyIfEmpty: false },
        ],
      },
    });
    const copy = (await call('POST', `/automations/${source.id}/duplicate`)).body;
    expect(copy).toMatchObject({ name: 'Evening (copy)', on: false, notice: null });
    const {
      id: _id,
      name: _name,
      on: _on,
      version: _version,
      notice: _notice,
      ...settings
    } = await open(source.id);
    expect(copy).toMatchObject(settings);

    const plain = async (id: string) => {
      const { scheduleRules, defaultValues, ...fields } = await stored(id);
      for (const key of [
        'id',
        'name',
        'enabled',
        'sortOrder',
        'notice',
        'runNowPosts',
        'createdAt',
        'updatedAt',
      ]) {
        delete fields[key];
      }
      const strip = (rows: any[]) =>
        rows
          .map(({ id: _1, automationId: _2, createdAt: _3, updatedAt: _4, ...row }) =>
            JSON.stringify(row)
          )
          .sort();
      return { fields, rules: strip(scheduleRules), values: strip(defaultValues) };
    };
    expect(await plain(copy.id)).toEqual(await plain(source.id));
    expect((await stored(copy.id)).runNowPosts).toBeNull();

    const second = (await call('POST', `/automations/${copy.id}/duplicate`)).body;
    expect(second.name).toBe('Evening (copy 2)');
  });

  it('lists those that are on first, by their next time, with what stops them', async () => {
    const [late, soon, off] = [
      await create({ name: 'Late' }),
      await create({ name: 'Soon' }),
      await create({ name: 'Off', on: false }),
    ];
    const block = { reason: 'helper_silent', text: 'Cannot post', fix: 'helper' };
    other.statuses.set(late.id, { nextAt: '2027-01-03T00:00:00.000Z', block, warning: null });
    other.statuses.set(soon.id, {
      nextAt: '2027-01-02T00:00:00.000Z',
      block: null,
      warning: 'Few',
    });
    const { automations, lasts } = (await call('GET', '/automations')).body;
    expect(lasts).toEqual({ left: 7, perDay: 2, until: null });
    expect(automations).toMatchObject([
      { id: soon.id, warning: 'Few', block: null },
      { id: late.id, block, nextAt: '2027-01-03T00:00:00.000Z' },
      { id: off.id, on: false, nextAt: null },
    ]);
  });

  it('previews settings that are not saved, and refuses wrong ones', async () => {
    const answer = await call('POST', '/automations/preview', input({ name: '' }));
    expect(answer).toMatchObject({
      status: 200,
      body: { sentence: '2 posts a day, at 10:30 and 15:30. Oldest first.', sharedWith: 2 },
    });
    const row = await create();
    await call('POST', '/automations/preview', { ...input(), id: row.id });
    expect(other.preview).toHaveBeenLastCalledWith(
      'artist',
      expect.objectContaining({ id: row.id })
    );
    const wrong = input({ schedule: [] });
    expect((await call('POST', '/automations/preview', wrong)).status).toBe(400);
    expect(await prisma.automation.count()).toBe(1);
  });

  it('knows the tiers of automations and of past jobs', async () => {
    await create({ audience: { type: 'subscribers', tiers: ['Tall', 'Grande'] } });
    const { id: deviationId } = await post();
    await prisma.subscriptionQueue.create({
      data: {
        userId: 'artist',
        deviationId,
        targetTierName: 'tall',
        targetTierNames: ['tall', 'Venti'],
        requiresMultiTier: true,
        idempotencyKey: 'k',
      },
    });
    const { tiers } = (await call('GET', '/automations/tiers')).body;
    expect(tiers.map((name: string) => name.toLowerCase())).toEqual(['grande', 'tall', 'venti']);
    expect((await call('GET', '/automations/tiers', undefined, 'someone')).body.tiers).toEqual([]);
  });

  describe('run now', () => {
    const run = (id: string, posts: unknown = 5) =>
      call('POST', `/automations/${id}/run`, { posts } as any);

    it('asks the publisher for it once, and shows it in the history', async () => {
      const row = await create();
      const asked = await run(row.id);
      expect(asked.status).toBe(202);
      const { runId } = asked.body;
      expect(await stored(row.id)).toMatchObject({ runNowPosts: 5, runNowLogId: runId });
      expect((await call('GET', `/history/${runId}`)).body).toMatchObject({
        automation: { id: row.id, name: 'Daily gallery' },
        outcome: 'working',
        manual: true,
        wanted: 5,
        taken: 0,
        reason: null,
        posts: [],
      });
      expect((await run(row.id)).status).toBe(409);
      expect(await prisma.automationExecutionLog.count()).toBe(1);

      // Turned off before it began
      await call('POST', `/automations/${row.id}/state`, { on: false });
      expect(await stored(row.id)).toMatchObject({ runNowPosts: null, runNowLogId: null });
      expect((await call('GET', `/history/${runId}`)).body).toMatchObject({
        outcome: 'skipped',
        reason: { code: 'other', text: 'It was turned off before it began.' },
      });
    });

    it('is refused while it is off, paused or not connected, and for wrong numbers', async () => {
      const row = await create({ on: false });
      expect((await run(row.id)).status).toBe(409);
      await call('POST', `/automations/${row.id}/state`, { on: true });
      for (const posts of [0, 101, 1.5, '5']) expect((await run(row.id, posts)).status).toBe(400);

      const { AppError } = await import('../middleware/error.js');
      other.assertNotPaused.mockRejectedValueOnce(
        new AppError(409, 'Posting is paused.', { code: 'posting_paused' })
      );
      expect((await run(row.id)).body.code).toBe('posting_paused');
      await prisma.user.update({
        where: { id: 'artist' },
        data: { deviantArtAuthState: 'reauth_required' },
      });
      expect((await run(row.id)).body.message).toContain('Reconnect');
      expect(await prisma.automationExecutionLog.count()).toBe(0);
    });
  });

  it('shows and changes nothing of another account', async () => {
    const { id, ...row } = await create();
    const run = await prisma.automationExecutionLog.create({ data: { automationId: id } });
    const before = await stored(id);
    for (const [method, path, body] of [
      ['GET', `/automations/${id}`],
      ['PUT', `/automations/${id}`, row],
      ['DELETE', `/automations/${id}`],
      ['POST', `/automations/${id}/state`, { on: false }],
      ['POST', `/automations/${id}/duplicate`],
      ['POST', `/automations/${id}/dismiss-notice`],
      ['POST', `/automations/${id}/run`, { posts: 1 }],
      ['POST', '/automations/preview', { ...row, id }],
      ['GET', `/history/${run.id}`],
    ] as [string, string, object?][]) {
      expect((await call(method, path, body, 'someone')).status, `${method} ${path}`).toBe(404);
    }
    expect((await call('GET', '/automations', undefined, 'someone')).body.automations).toEqual([]);
    expect((await call('GET', '/history', undefined, 'someone')).body.items).toEqual([]);
    expect(await stored(id)).toEqual(before);
  });

  describe('history', () => {
    const addRun = (automationId: string, minutesAgo: number, fields: object = {}) =>
      prisma.automationExecutionLog.create({
        data: {
          automationId,
          plannedFor: new Date(Date.now() - minutesAgo * MINUTE),
          requestedCount: 1,
          outcome: 'done',
          ...fields,
        },
      });
    const list = async (query = '') => (await call('GET', `/history${query}`)).body;

    it('says what became of the posts of each run', async () => {
      const { id } = await create();
      const run = await addRun(id, 1, { requestedCount: 6, scheduledCount: 6 });
      const ofRun = { automationRunId: run.id, automationId: id };
      for (const status of [
        'published',
        'published',
        'failed',
        'scheduled',
        'scheduled',
        'draft',
      ]) {
        await post({ ...ofRun, status });
      }
      const all = await addRun(id, 2, { scheduledCount: 1 });
      await post({ automationRunId: all.id, status: 'failed' });
      // Kept private: it is where it should be
      const kept = await addRun(id, 3, { scheduledCount: 1 });
      await post({ automationRunId: kept.id, status: 'draft', stashItemId: '1' });

      const { items } = await list();
      expect(items).toMatchObject([
        {
          wanted: 6,
          taken: 6,
          wentOut: 2,
          failed: 1,
          // And one was taken back to Ready since
          onTheWay: 2,
          outcome: 'partly',
          reason: { code: 'other', text: '1 post could not be published.' },
        },
        { wentOut: 0, failed: 1, outcome: 'nothing' },
        { wentOut: 1, failed: 0, outcome: 'done', reason: null },
      ]);
      expect(items[0].sample).toHaveLength(4);
      expect((await call('GET', `/history/${run.id}`)).body.posts).toHaveLength(6);
      expect((await open(id)).last).toEqual(items[0]);
      expect((await list('?problems=1')).items).toHaveLength(2);
    });

    it('gives the reason of every run that posted nothing', async () => {
      const { id } = await create();
      const none = { outcome: 'nothing' };
      await addRun(id, 1, { ...none, reasonCode: 'no_images', requestedCount: 5 });
      await addRun(id, 2, {
        outcome: 'partly',
        reasonCode: 'no_images',
        requestedCount: 5,
        scheduledCount: 2,
      });
      await addRun(id, 3, { outcome: 'skipped', reasonCode: 'paused' });
      await addRun(id, 4, {
        outcome: 'missed',
        reasonCode: 'server_off',
        missedCount: 4,
        plannedUntil: new Date(Date.now() - 2 * MINUTE),
      });
      await addRun(id, 5, {
        ...none,
        reasonCode: 'other',
        errorMessage: 'connect ECONNREFUSED 192.0.2.1:5432',
      });
      await addRun(id, 6, { outcome: 'working', reasonCode: 'interrupted' });
      // Of older versions
      const unknown = { requestedCount: null, outcome: 'nothing' };
      await addRun(id, 7, { ...unknown, errorMessage: 'No drafts available' });
      await addRun(id, 8, {
        ...unknown,
        errorMessage: 'No dry-run-verified Sta.sh drafts available',
      });

      const { items } = await list();
      expect(items.map((item: any) => item.reason?.text ?? null)).toEqual([
        'No Ready images were left.',
        'Only 2 of 5 images were left.',
        'Posting was paused.',
        'The server was off.',
        expect.not.stringContaining('192.0.2.1'),
        null,
        'No Ready images were left.',
        null,
      ]);
      expect(items[3]).toMatchObject({ missed: 4, plannedUntil: '2026-12-31T23:58:00.000Z' });
      expect(items.map((item: any) => item.detailed)).toEqual([
        ...Array.from({ length: 6 }, () => true),
        false,
        false,
      ]);
      expect((await list('?problems=1')).items).toHaveLength(7);
    });

    it('comes in pages that stay complete while runs are added', async () => {
      const first = await create();
      const second = await create({ name: 'Second' });
      for (let index = 0; index < 6; index++) {
        // All at the same minute
        await addRun(index % 2 ? first.id : second.id, 10);
      }
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const page: any = await list(`?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
        seen.push(...page.items.map((item: any) => item.id));
        cursor = page.next;
        await addRun(first.id, 0);
      } while (cursor);
      expect(new Set(seen).size).toBe(6);
      expect(seen).toHaveLength(6);

      const ofSecond = (await list(`?automation=${second.id}`)).items;
      expect(ofSecond).toHaveLength(3);
      expect((await call('GET', '/history?cursor=nonsense')).status).toBe(400);
    });
  });
});
