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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  agentKey: { findUnique: vi.fn(), updateMany: vi.fn() },
  agentActivity: { create: vi.fn(), update: vi.fn() },
  instanceUser: { findUnique: vi.fn() },
}));
vi.mock('../db/index.js', () => ({ prisma: mocks }));
vi.mock('./logger.js', () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));

import { AppError } from '../middleware/error.js';
import {
  authenticateAgent,
  generateAgentKey,
  runAgentCall,
  serverDay,
  type Agent,
} from './agent-access.js';

// Sign-in, accounts and the daily limit are tested on a real database in
// routes/agent-keys.postgres.test.ts
describe('agent calls', () => {
  let count = 0;
  const makeAgent = (fields: Partial<Agent> = {}): Agent => ({
    keyId: `key-${++count}`, // Calls are counted per key
    name: 'Agent',
    creatorId: 'u1',
    permissions: ['edit'],
    accountIds: ['u1'],
    callsPerMinute: 120,
    postsPerDay: 50,
    publishNeedsApproval: true,
    ...fields,
  });
  const read = { tool: 'get_post', permission: null };
  const saved = () => mocks.agentActivity.update.mock.calls.at(-1)?.[0].data;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.agentActivity.create.mockResolvedValue({ id: 'a1' });
    mocks.agentActivity.update.mockResolvedValue({});
  });
  afterEach(() => vi.useRealTimers());

  it('refuses a call without the permission and logs it', async () => {
    const work = vi.fn();
    const call = runAgentCall(
      makeAgent(),
      { tool: 'schedule_posts', permission: 'schedule' },
      work
    );
    await expect(call).rejects.toMatchObject({ reason: 'missing_permission', statusCode: 403 });
    expect(work).not.toHaveBeenCalled();
    expect(saved()).toMatchObject({
      result: 'refused',
      message: expect.stringContaining('"schedule" permission'),
    });
  });

  it('refuses an account that the key does not cover', async () => {
    const call = runAgentCall(makeAgent(), read, async (c) => c.requireAccount('u2'));
    await expect(call).rejects.toMatchObject({ reason: 'account_not_covered' });
    expect(saved()).toMatchObject({ result: 'refused', accounts: { create: [] } });
  });

  it('runs nothing that it cannot log', async () => {
    mocks.agentActivity.create.mockRejectedValue(new Error('down'));
    const work = vi.fn();
    await expect(runAgentCall(makeAgent(), read, work)).rejects.toThrow('down');
    expect(work).not.toHaveBeenCalled();
  });

  it('returns the result of work that is done even if the log fails afterwards', async () => {
    mocks.agentActivity.update.mockRejectedValue(new Error('down'));
    expect(await runAgentCall(makeAgent(), read, async () => 'scheduled')).toBe('scheduled');
  });

  it('keeps internal errors out of the log', async () => {
    const fail = (error: Error) =>
      runAgentCall(makeAgent(), read, () => Promise.reject(error)).catch((e) => e);
    const internal = new Error('connect ECONNREFUSED 10.0.0.1:5432');
    expect(await fail(internal)).toBe(internal);
    expect(saved()).toMatchObject({ result: 'failed', message: 'Something went wrong in Isekai.' });

    await fail(new AppError(409, 'This post changed.'));
    expect(saved()).toMatchObject({ result: 'refused', message: 'This post changed.' });
  });

  it('logs a call in which every post was refused as refused', async () => {
    await runAgentCall(makeAgent(), read, async (call) => {
      call.refused('Not a draft.', 'u1', 'p1');
      call.refused('Not a draft.');
    });
    expect(saved()).toMatchObject({
      result: 'refused',
      message: '2 refused: Not a draft.',
      accounts: { create: [{ userId: 'u1', postIds: [], refusedPostIds: ['p1'] }] },
    });
  });

  it('limits the calls of each key by the minute and logs the first refusal', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const agent = makeAgent({ callsPerMinute: 2 });
    const run = (who = agent) => runAgentCall(who, read, async () => 'ok');
    await run();
    vi.advanceTimersByTime(20_000);
    await run();

    for (let i = 0; i < 3; i++) {
      await expect(run()).rejects.toMatchObject({
        reason: 'call_limit',
        statusCode: 429,
        retryAfterSeconds: 40,
      });
    }
    expect(mocks.agentActivity.create).toHaveBeenCalledTimes(3);
    expect(await run(makeAgent())).toBe('ok');

    vi.advanceTimersByTime(40_000);
    expect(await run()).toBe('ok');
    await expect(run()).rejects.toMatchObject({ retryAfterSeconds: 20 });
  });
});

describe('agent keys', () => {
  it('look up a key by its hash, and nothing that is not one', async () => {
    mocks.agentKey.findUnique.mockResolvedValue(null);
    for (const key of ['', 'isk_' + 'a'.repeat(64), 'isa_' + 'A'.repeat(64), 'isa_abc']) {
      expect(await authenticateAgent(key)).toBeNull();
    }
    expect(mocks.agentKey.findUnique).not.toHaveBeenCalled();

    const { key, hash } = generateAgentKey();
    expect(await authenticateAgent(key)).toBeNull();
    expect(mocks.agentKey.findUnique.mock.calls[0][0].where).toEqual({ keyHash: hash });
  });

  it('count days on the clock of the server', () => {
    const late = new Date(2027, 0, 31, 23, 59);
    expect(serverDay(late).toISOString()).toBe('2027-01-31T00:00:00.000Z');
  });
});
