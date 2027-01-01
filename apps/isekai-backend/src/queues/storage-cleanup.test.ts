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

const mocks = vi.hoisted(() => ({ add: vi.fn(), worker: vi.fn() }));
vi.mock('ioredis', () => ({
  Redis: class {
    on() {}
    sendCommand() {}
  },
}));
vi.mock('bullmq', () => ({
  Queue: class {
    on() {}
    add = mocks.add;
  },
  Worker: mocks.worker,
}));

describe('queueStorageCleanup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.REDIS_URL = 'redis://localhost:6379';
  });

  it('queues one cleanup per post and leaves the work to the publisher', async () => {
    const { queueStorageCleanup } = await import('./storage-cleanup.js');

    await queueStorageCleanup('dev-123', 'user-123');

    expect(mocks.add).toHaveBeenCalledWith(
      'cleanup',
      { deviationId: 'dev-123', userId: 'user-123' },
      { jobId: 'storage-cleanup-dev-123' }
    );
    expect(mocks.worker).not.toHaveBeenCalled();
  });
});
