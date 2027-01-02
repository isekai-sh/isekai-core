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

import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PostRow } from '@isekai/shared/api';

const db = vi.hoisted(() => ({
  user: { findUniqueOrThrow: vi.fn() },
  automation: { findMany: vi.fn() },
  saleQueue: { count: vi.fn() },
  generationRecipe: { findMany: vi.fn() },
  comfyConnection: { findMany: vi.fn() },
  deviation: { count: vi.fn(), findFirst: vi.fn() },
}));
vi.mock('../db/index.js', () => ({ prisma: db }));
vi.mock('@isekai/shared/service', () => ({ logFailure: vi.fn() }));
vi.mock('../lib/agent-request-rows.js', () => ({ listRequests: vi.fn() }));
vi.mock('../lib/forecast.js', () => ({ automationStatuses: vi.fn(), nextComingItems: vi.fn() }));
vi.mock('../lib/post-row.js', () => ({
  findPostRows: vi.fn(),
  postRowsByIds: vi.fn(),
  tabWhere: (userId: string, tab: string) => ({ userId, tab }),
}));

import { logFailure } from '@isekai/shared/service';
import { listRequests } from '../lib/agent-request-rows.js';
import { automationStatuses, nextComingItems } from '../lib/forecast.js';
import { findPostRows, postRowsByIds } from '../lib/post-row.js';
import { homeRouter } from './home.js';

const NOW = new Date('2027-01-01T11:00:00Z');
const app = express();
app.use((req, _res, next) => {
  req.user = { id: 'me' } as Express.User;
  next();
});
app.use('/home', homeRouter);

let server: Server;
beforeAll(() => new Promise<void>((done) => (server = app.listen(0, '127.0.0.1', done))));
afterAll(() => void server.close());
const getHome = async () => {
  const { port } = server.address() as AddressInfo;
  const response = await fetch(`http://127.0.0.1:${port}/home`);
  expect(response.status).toBe(200);
  return (await response.json()) as any;
};

const failed = (id: string, problem: Partial<PostRow['problem']>) =>
  ({
    id,
    state: 'failed',
    problem: { text: 'DeviantArt was down', fix: 'retry', group: 'down', at: '', ...problem },
  }) as PostRow;
const item = { type: 'post', at: '2027-01-01T12:00:00.000Z', post: { id: 'next' } };
const lasts = { left: 10, perDay: 2, until: null };

/** An account in which nothing needs anybody. */
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  db.user.findUniqueOrThrow.mockResolvedValue({
    deviantArtAuthState: 'active',
    refreshTokenExpiresAt: new Date('2027-03-01'),
  });
  db.automation.findMany.mockResolvedValue([]);
  db.saleQueue.count.mockResolvedValue(0);
  db.generationRecipe.findMany.mockResolvedValue([]);
  db.comfyConnection.findMany.mockResolvedValue([]);
  db.deviation.count.mockResolvedValue(0);
  db.deviation.findFirst.mockResolvedValue({ id: 'any' });
  vi.mocked(listRequests).mockResolvedValue({ items: [], next: null });
  vi.mocked(automationStatuses).mockResolvedValue(new Map());
  vi.mocked(nextComingItems).mockResolvedValue({ items: [item], lasts } as never);
  vi.mocked(findPostRows).mockResolvedValue([]);
  vi.mocked(postRowsByIds).mockResolvedValue([]);
});

/** Everything that can need somebody, at once. */
function everythingIsWrong() {
  db.user.findUniqueOrThrow.mockResolvedValue({
    deviantArtAuthState: 'active',
    // Nobody noticed yet that it ran out
    refreshTokenExpiresAt: new Date('2026-12-31'),
  });
  vi.mocked(findPostRows).mockImplementation(async (_userId, { where }) =>
    (where as { tab?: string }).tab === 'failed'
      ? [
          failed('f1', {}),
          failed('live', { fix: 'answer', group: 'live' }),
          failed('tags', { fix: 'edit', field: 'tags', group: 'tags', text: 'Too many tags' }),
          ...['f2', 'f3', 'f4', 'f5'].map((id) => failed(id, {})),
        ]
      : []
  );
  vi.mocked(listRequests).mockResolvedValue({
    items: [
      { id: 'later', expiresAt: '2027-01-02T10:00:00.000Z', posts: [{ id: 'p1' }] },
      { id: 'sooner', expiresAt: '2027-01-02T08:00:00.000Z', posts: [{ id: 'p2' }, { id: 'p1' }] },
    ],
    next: null,
  } as never);
  vi.mocked(postRowsByIds).mockResolvedValue([
    { id: 'p1', title: 'One' },
    { id: 'p2', title: 'Two' },
  ] as PostRow[]);
  const blocked = (reason: string) => ({ nextAt: null, warning: null, block: { reason } });
  db.automation.findMany.mockResolvedValue(
    ['silent', 'paused', 'reconnect', 'fine'].map((id) => ({ id, name: id }))
  );
  vi.mocked(automationStatuses).mockResolvedValue(
    new Map([
      ['silent', blocked('helper_silent')],
      ['paused', blocked('paused')],
      ['reconnect', blocked('reconnect')],
      ['fine', { nextAt: null, warning: null, block: null }],
    ]) as never
  );
  db.saleQueue.count.mockResolvedValue(2);
  db.generationRecipe.findMany.mockResolvedValue([
    { id: 'g', name: 'Nightly', pauseReason: 'It failed 5 times in a row.' },
  ]);
  db.comfyConnection.findMany.mockResolvedValue([
    { id: 'c', name: 'Desk', unreachableSince: new Date('2027-01-01T09:00:00Z') },
  ]);
  db.deviation.count.mockImplementation(async ({ where }) => (where.tab === 'review' ? 180 : 0));
}

describe('GET /home', () => {
  it('lists what needs a person, the most urgent first and failures by cause', async () => {
    everythingIsWrong();
    const home = await getHome();

    expect(home.needsYou).toMatchObject([
      { type: 'reconnect' },
      { type: 'may_be_live', post: { id: 'live' } },
      { type: 'request', request: { id: 'sooner', posts: [{ title: 'Two' }, { title: 'One' }] } },
      { type: 'request', request: { id: 'later', posts: [{ title: 'One' }] } },
      { type: 'failed', group: 'down', fix: 'retry', ids: ['f1', 'f2', 'f3', 'f4', 'f5'] },
      { type: 'failed', group: 'tags', fix: 'edit', field: 'tags', ids: ['tags'] },
      // Not the two that the whole account is stopped by
      { type: 'automation', id: 'silent', block: { reason: 'helper_silent' } },
      { type: 'sales_failed', count: 2 },
      { type: 'generator_paused', name: 'Nightly', reason: 'It failed 5 times in a row.' },
      { type: 'comfy_silent', name: 'Desk', since: '2027-01-01T09:00:00.000Z' },
      { type: 'review', count: 180 },
    ]);
    expect(home.needsYou[4].sample).toHaveLength(4);
    expect(home.missing).toEqual([]);
  });

  it('asks for nothing if nothing is wrong', async () => {
    expect(await getHome()).toEqual({
      needsYou: [],
      comingUp: [item],
      lasts,
      wentOut: { total: 0, posts: [] },
      week: expect.any(Array),
      isNew: false,
      missing: [],
    });
  });

  it('counts only what went out in the last 24 hours, and only of this account', async () => {
    db.deviation.count.mockImplementation(async ({ where }) => (where.AND ? 30 : 0));
    vi.mocked(findPostRows).mockImplementation(async (_userId, { where }) =>
      (where as { AND?: unknown }).AND ? [{ id: 'out' } as PostRow] : []
    );
    expect((await getHome()).wentOut).toEqual({ total: 30, posts: [{ id: 'out' }] });
    const where = {
      AND: [
        { userId: 'me', tab: 'published' },
        { publishedAt: { gte: new Date('2026-12-31T11:00:00Z') } },
      ],
    };
    expect(db.deviation.count).toHaveBeenCalledWith({ where });
    expect(findPostRows).toHaveBeenCalledWith('me', expect.objectContaining({ where, take: 12 }));
  });

  it('counts each of the last 7 days by the clock of the server, today last', async () => {
    vi.stubEnv('TZ', 'Asia/Jakarta');
    try {
      // One post, at 23:30 in Jakarta yesterday
      const at = new Date('2026-12-31T16:30:00Z');
      db.deviation.count.mockImplementation(async ({ where }) => {
        const { gte, lt } = where.AND?.[1].publishedAt ?? {};
        return lt && gte <= at && at < lt ? 1 : 0;
      });
      const { week } = await getHome();
      expect(week).toHaveLength(7);
      expect(week[0]).toEqual({ day: '2026-12-26', count: 0 });
      expect(week.slice(-2)).toEqual([
        { day: '2026-12-31', count: 1 },
        { day: '2027-01-01', count: 0 },
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('only names a silent ComfyUI that a generator needs, after 10 minutes', async () => {
    await getHome();
    expect(db.comfyConnection.findMany.mock.calls[0][0].where).toEqual({
      userId: 'me',
      enabled: true,
      unreachableSince: { lte: new Date('2027-01-01T10:50:00Z') },
      recipes: { some: { enabled: true } },
    });
  });

  it('knows an account that never had a post', async () => {
    db.deviation.findFirst.mockResolvedValue(null);
    expect((await getHome()).isNew).toBe(true);
    db.deviation.findFirst.mockRejectedValue(new Error('down'));
    expect((await getHome()).isNew).toBe(false);
  });

  it.each([
    [
      'comingUp',
      ['comingUp', 'lasts'],
      () => vi.mocked(nextComingItems).mockRejectedValue(new Error('x')),
    ],
    [
      'wentOut',
      ['wentOut', 'week'],
      () =>
        db.deviation.count.mockImplementation(({ where }) =>
          where.AND ? Promise.reject(new Error('x')) : Promise.resolve(180)
        ),
    ],
  ])('shows the rest without %s', async (part, missing, breakIt) => {
    everythingIsWrong();
    breakIt();
    const home = await getHome();
    expect(home[part]).toBeNull();
    expect(home.missing).toEqual(missing);
    expect(home.needsYou).toHaveLength(11);
    expect(logFailure).toHaveBeenCalledTimes(part === 'wentOut' ? 2 : 1);
  });

  it('shows the other things that need you if one of them cannot be loaded', async () => {
    everythingIsWrong();
    vi.mocked(automationStatuses).mockRejectedValue(new Error('x'));
    const home = await getHome();
    expect(home.needsYou).toHaveLength(10);
    expect(home.missing).toEqual(['needsYou']);
    expect(home.comingUp).toEqual([item]);
  });
});
