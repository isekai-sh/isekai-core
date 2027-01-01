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

import { beforeEach, describe, expect, it, vi } from 'vitest';

process.env.REDIS_URL = 'redis://localhost:6379';

const mocks = vi.hoisted(() => ({
  add: vi.fn(),
  getJob: vi.fn(),
  close: vi.fn(),
  remove: vi.fn(),
  getState: vi.fn(),
  workerConstructor: vi.fn(),
}));

vi.mock('ioredis', () => ({
  Redis: class MockRedis {
    on() {}
    sendCommand = vi.fn();
  },
}));

vi.mock('bullmq', () => ({
  Queue: class MockQueue {
    on() {}
    add = mocks.add;
    getJob = mocks.getJob;
    close = mocks.close;
  },
  Worker: class MockWorker {
    constructor(...args: unknown[]) {
      mocks.workerConstructor(...args);
    }
  },
}));

describe('backend deviation publisher queue producer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getJob.mockResolvedValue(null);
  });

  it('does not construct a BullMQ worker in the backend process', async () => {
    await import('./deviation-publisher.js');
    expect(mocks.workerConstructor).not.toHaveBeenCalled();
  });

  it('schedules a delayed publish job', async () => {
    const { scheduleDeviation } = await import('./deviation-publisher.js');
    const publishAt = new Date(Date.now() + 60_000);
    await scheduleDeviation('dev-1', 'user-1', publishAt, 'single');
    expect(mocks.add).toHaveBeenCalledWith(
      'publish-deviation',
      { deviationId: 'dev-1', userId: 'user-1', uploadMode: 'single' },
      expect.objectContaining({ jobId: 'deviation-dev-1', delay: expect.any(Number) })
    );
  });

  it('does not duplicate active jobs', async () => {
    mocks.getState.mockResolvedValue('active');
    mocks.getJob.mockResolvedValue({ getState: mocks.getState, remove: mocks.remove });
    const { publishDeviationNow } = await import('./deviation-publisher.js');
    await publishDeviationNow('dev-1', 'user-1', 'single');
    expect(mocks.add).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it.each(['delayed', 'waiting', 'prioritized'])(
    'replaces a %s job, which would publish at its old time',
    async (state) => {
      mocks.getState.mockResolvedValue(state);
      mocks.getJob.mockResolvedValue({ getState: mocks.getState, remove: mocks.remove });
      const { publishDeviationNow, scheduleDeviation } = await import('./deviation-publisher.js');
      await publishDeviationNow('dev-1', 'user-1', 'single');
      await scheduleDeviation('dev-1', 'user-1', new Date(Date.now() + 60_000), 'single');
      expect(mocks.remove).toHaveBeenCalledTimes(2);
      expect(mocks.add).toHaveBeenCalledTimes(2);
    }
  );

  it('replaces a failed job before requeueing', async () => {
    mocks.getState.mockResolvedValue('failed');
    mocks.getJob.mockResolvedValue({ getState: mocks.getState, remove: mocks.remove });
    const { publishDeviationNow } = await import('./deviation-publisher.js');
    await publishDeviationNow('dev-1', 'user-1', 'single');
    expect(mocks.remove).toHaveBeenCalledOnce();
    expect(mocks.add).toHaveBeenCalledOnce();
  });

  it('cancels an existing scheduled job', async () => {
    mocks.getJob.mockResolvedValue({ remove: mocks.remove });
    const { cancelScheduledDeviation } = await import('./deviation-publisher.js');
    await expect(cancelScheduledDeviation('dev-1')).resolves.toBe(true);
    expect(mocks.remove).toHaveBeenCalledOnce();
  });
});
