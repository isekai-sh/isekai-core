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
import type { Job } from 'bullmq';

const mocks = vi.hoisted(() => ({
  userFindMany: vi.fn(),
  refresh: vi.fn(),
  queueAdd: vi.fn(),
  getRepeatableJobs: vi.fn(),
  removeRepeatableByKey: vi.fn(),
  on: vi.fn(),
}));

vi.mock('../db/index.js', () => ({
  prisma: {
    user: { findMany: mocks.userFindMany },
  },
}));
vi.mock('../lib/deviantart.js', () => ({ refreshTokenIfNeeded: mocks.refresh }));
vi.mock('ioredis', () => ({
  Redis: class {
    on() {}
  },
}));

let processor: ((job: Job<any>) => Promise<any>) | undefined;
vi.mock('bullmq', () => ({
  Queue: class MockQueue {
    on() {}
    add = mocks.queueAdd;
    getRepeatableJobs = mocks.getRepeatableJobs;
    removeRepeatableByKey = mocks.removeRepeatableByKey;
  },
  Worker: class MockWorker {
    constructor(_name: string, next: (job: Job<any>) => Promise<any>) {
      processor = next;
    }
    on(event: string, handler: (...args: unknown[]) => void) {
      mocks.on(event, handler);
      return this;
    }
  },
}));

const user = {
  id: 'user-1',
  username: 'artist',
  refreshTokenExpiresAt: new Date(Date.now() + 30 * 86_400_000),
};

describe('token maintenance', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mocks.userFindMany.mockResolvedValue([]);
    mocks.getRepeatableJobs.mockResolvedValue([]);
    await vi.resetModules();
    await import('./token-maintenance.js');
  });

  afterEach(() => vi.useRealTimers());

  it('schedules the active guardian and long-term maintenance', async () => {
    mocks.getRepeatableJobs.mockResolvedValue([{ key: 'old-maintenance' }]);
    const { scheduleTokenMaintenance } = await import('./token-maintenance.js');
    await scheduleTokenMaintenance();
    expect(mocks.removeRepeatableByKey).toHaveBeenCalledWith('old-maintenance');
    expect(mocks.queueAdd).toHaveBeenCalledWith(
      'active-account-guardian',
      { type: 'active_account_guardian' },
      expect.objectContaining({ repeat: { pattern: '*/10 * * * *' } })
    );
    expect(mocks.queueAdd).toHaveBeenCalledWith(
      'long-term-token-maintenance',
      { type: 'long_term_maintenance' },
      expect.objectContaining({ repeat: { pattern: '17 2 * * *' } })
    );
  });

  it('refreshes only active accounts with scheduled work or enabled automation', async () => {
    mocks.userFindMany.mockResolvedValue([user]);
    mocks.refresh.mockResolvedValue('access');
    const pending = processor!({ data: { type: 'active_account_guardian' } } as Job<any>);
    await vi.advanceTimersByTimeAsync(300);
    const result = await pending;
    expect(mocks.userFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ deviantArtAuthState: 'active' }),
      })
    );
    expect(mocks.refresh).toHaveBeenCalledWith(user);
    expect(result).toMatchObject({ checked: 1, refreshed: 1, failed: 0 });
  });

  it('records an invalid refresh without moving scheduled deviations to Draft', async () => {
    mocks.userFindMany.mockResolvedValue([user]);
    mocks.refresh.mockRejectedValue(
      Object.assign(new Error('reconnect'), { code: 'REFRESH_TOKEN_EXPIRED' })
    );
    const pending = processor!({ data: { type: 'active_account_guardian' } } as Job<any>);
    await vi.advanceTimersByTimeAsync(300);
    const result = await pending;
    expect(result).toMatchObject({ reauthRequired: 1, failed: 1 });
  });

  it('goes on with the next account after a temporary failure', async () => {
    mocks.userFindMany.mockResolvedValue([user, { ...user, id: 'user-2' }]);
    mocks.refresh
      .mockRejectedValueOnce(new Error('temporary network failure'))
      .mockResolvedValueOnce('access');
    const pending = processor!({ data: { type: 'long_term_maintenance' } } as Job<any>);
    await vi.advanceTimersByTimeAsync(600);
    expect(await pending).toEqual({ checked: 2, refreshed: 1, failed: 1, reauthRequired: 0 });
  });

  it('reports worker completion and errors without logging the job payload', () => {
    const info = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const handler = (event: string) => mocks.on.mock.calls.find(([name]) => name === event)![1];
      const job = { data: { privateValue: 'not-for-logs' } };
      handler('completed')(job, { refreshed: 1 });
      handler('failed')(job, new Error('job failed'));
      handler('error')(new Error('worker failed'));
      expect(info).toHaveBeenCalledWith('[Token Maintenance] Job completed:', { refreshed: 1 });
      expect(error).toHaveBeenCalledWith('[Token Maintenance] Job failed:', 'job failed');
      expect(error).toHaveBeenCalledWith('[Token Maintenance] Queue error:', expect.any(Error));
      expect(JSON.stringify([...info.mock.calls, ...error.mock.calls])).not.toContain(
        'not-for-logs'
      );
    } finally {
      info.mockRestore();
      error.mockRestore();
    }
  });
});
