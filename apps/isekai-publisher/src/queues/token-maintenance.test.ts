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
  userUpdateMany: vi.fn(),
  deviationCount: vi.fn(),
  refresh: vi.fn(),
  warningEmail: vi.fn(),
  expiredEmail: vi.fn(),
  queueAdd: vi.fn(),
  getRepeatableJobs: vi.fn(),
  removeRepeatableByKey: vi.fn(),
  on: vi.fn(),
}));

vi.mock('../db/index.js', () => ({
  prisma: {
    user: { findMany: mocks.userFindMany, updateMany: mocks.userUpdateMany },
    deviation: { count: mocks.deviationCount },
  },
}));
vi.mock('../lib/deviantart.js', () => ({ refreshTokenIfNeeded: mocks.refresh }));
vi.mock('../lib/email-service.js', () => ({
  sendRefreshTokenWarningEmail: mocks.warningEmail,
  sendRefreshTokenExpiredEmail: mocks.expiredEmail,
}));
vi.mock('ioredis', () => ({ Redis: class MockRedis {} }));

let processor: ((job: Job<any>) => Promise<any>) | undefined;
vi.mock('bullmq', () => ({
  Queue: class MockQueue {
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
  refreshTokenWarningEmailSent: false,
  refreshTokenExpiredEmailSent: false,
};

describe('token maintenance', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mocks.userFindMany.mockResolvedValue([]);
    mocks.userUpdateMany.mockResolvedValue({ count: 1 });
    mocks.deviationCount.mockResolvedValue(0);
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
    mocks.deviationCount.mockResolvedValue(3);
    const pending = processor!({ data: { type: 'active_account_guardian' } } as Job<any>);
    await vi.advanceTimersByTimeAsync(300);
    const result = await pending;
    expect(result).toMatchObject({ reauthRequired: 1, failed: 1 });
    expect(mocks.expiredEmail).toHaveBeenCalledWith(user, 3);
  });

  it('reloads rotated credentials before deciding whether to send an expiry warning', async () => {
    const expiringUser = {
      ...user,
      refreshTokenExpiresAt: new Date(Date.now() + 10 * 86_400_000),
    };
    const rotatedUser = {
      ...expiringUser,
      refreshTokenExpiresAt: new Date(Date.now() + 90 * 86_400_000),
    };
    mocks.userFindMany.mockResolvedValueOnce([expiringUser]).mockResolvedValueOnce([rotatedUser]);
    mocks.refresh.mockResolvedValue('access');

    const pending = processor!({ data: { type: 'long_term_maintenance' } } as Job<any>);
    await vi.advanceTimersByTimeAsync(300);
    await pending;

    expect(mocks.userFindMany).toHaveBeenCalledTimes(2);
    expect(mocks.warningEmail).not.toHaveBeenCalled();
  });

  it('does not send duplicate reconnect notifications after another worker claims one', async () => {
    mocks.userFindMany.mockResolvedValue([user]);
    mocks.refresh.mockRejectedValue(
      Object.assign(new Error('reconnect'), { code: 'REFRESH_TOKEN_EXPIRED' })
    );
    mocks.userUpdateMany.mockResolvedValue({ count: 0 });
    const pending = processor!({ data: { type: 'active_account_guardian' } } as Job<any>);
    await vi.advanceTimersByTimeAsync(300);
    expect(await pending).toMatchObject({ reauthRequired: 1 });
    expect(mocks.expiredEmail).not.toHaveBeenCalled();
  });

  it('warns when credentials are still near expiry after a transient refresh failure', async () => {
    const expiringUser = {
      ...user,
      refreshTokenExpiresAt: new Date(Date.now() + 10 * 86_400_000),
    };
    mocks.userFindMany.mockResolvedValue([expiringUser]);
    mocks.refresh.mockRejectedValue(new Error('temporary network failure'));
    mocks.deviationCount.mockResolvedValue(2);
    const pending = processor!({ data: { type: 'long_term_maintenance' } } as Job<any>);
    await vi.advanceTimersByTimeAsync(300);
    expect(await pending).toMatchObject({ failed: 1, reauthRequired: 0 });
    expect(mocks.warningEmail).toHaveBeenCalledWith(expiringUser, 10, 2);
    expect(mocks.expiredEmail).not.toHaveBeenCalled();
    expect(mocks.userUpdateMany).toHaveBeenCalledWith({
      where: { id: user.id, refreshTokenWarningEmailSent: false },
      data: { refreshTokenWarningEmailSent: true },
    });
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
      expect(error).toHaveBeenCalledWith('[Token Maintenance] Worker error:', 'worker failed');
      expect(JSON.stringify([...info.mock.calls, ...error.mock.calls])).not.toContain('not-for-logs');
    } finally {
      info.mockRestore();
      error.mockRestore();
    }
  });
});
