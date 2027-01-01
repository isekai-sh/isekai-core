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
  remove: vi.fn(),
  rows: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    updateMany: vi.fn(),
    deleteMany: vi.fn(),
    count: vi.fn(),
  },
  files: { count: vi.fn() },
  variants: { count: vi.fn() },
  posts: { count: vi.fn() },
}));
vi.mock('@isekai/shared/storage', () => ({
  createStorageService: () => ({ delete: mocks.remove }),
  getS3ConfigFromEnv: vi.fn(),
}));
vi.mock('../db/index.js', () => ({
  prisma: {
    storageDeletion: mocks.rows,
    deviationFile: mocks.files,
    deviationFileVariant: mocks.variants,
    deviation: mocks.posts,
  },
}));

import {
  countStorageDeletions,
  drainStorageDeletions,
  startStorageDeletions,
  stopStorageDeletions,
  waitAfter,
} from './storage-deletions.js';

// Claims, outages and two workers are tested on a real database (*.postgres.test.ts)
describe('storage deletions', () => {
  const nextAttemptAt = new Date('2026-01-01');
  const row = { id: 'row', storageKey: 'a.png', attempts: 2, nextAttemptAt };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    mocks.rows.findMany.mockResolvedValue([]);
    mocks.rows.updateMany.mockResolvedValue({ count: 1 });
    mocks.rows.count.mockResolvedValue(0);
    mocks.files.count.mockResolvedValue(0);
    mocks.variants.count.mockResolvedValue(0);
    mocks.posts.count.mockResolvedValue(0);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('waits twice as long after each try, up to 6 hours', () => {
    expect([1, 2, 3, 9, 10, 5000].map((tries) => waitAfter(tries) / 60_000)).toEqual([
      1, 2, 4, 256, 360, 360,
    ]);
  });

  it('deletes the object and then the row', async () => {
    mocks.rows.findMany.mockResolvedValueOnce([row]);
    expect(await drainStorageDeletions()).toBe(1);
    expect(mocks.remove).toHaveBeenCalledWith('a.png', { timeoutMs: 30_000 });
    expect(mocks.rows.deleteMany).toHaveBeenCalledOnce();
  });

  it('leaves a row alone that another worker claimed', async () => {
    mocks.rows.findMany.mockResolvedValueOnce([row]);
    mocks.rows.updateMany.mockResolvedValue({ count: 0 });
    await drainStorageDeletions();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it.each([mocks.files, mocks.variants])('keeps an object that is still used', async (users) => {
    mocks.rows.findMany.mockResolvedValueOnce([row]);
    users.count.mockResolvedValue(1);
    await drainStorageDeletions();
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.rows.deleteMany).toHaveBeenCalledOnce();
  });

  it('keeps the row and the reason if the object cannot be deleted', async () => {
    mocks.rows.findMany.mockResolvedValueOnce([row]);
    mocks.remove.mockRejectedValue(new Error('x'.repeat(900)));
    expect(await drainStorageDeletions()).toBe(0);
    expect(mocks.rows.deleteMany).not.toHaveBeenCalled();
    expect(mocks.rows.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'row', nextAttemptAt: expect.any(Date) },
      data: { nextAttemptAt: new Date(Date.now() + waitAfter(3)), lastError: 'x'.repeat(500) },
    });
  });

  it('runs every 30 seconds, also after a failed run, until it is stopped', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.rows.findMany.mockRejectedValueOnce(new Error('Database is down'));
    startStorageDeletions();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(log).toHaveBeenCalledOnce();
    expect(mocks.rows.findMany).toHaveBeenCalledTimes(2);

    await stopStorageDeletions();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(mocks.rows.findMany).toHaveBeenCalledTimes(2);
  });

  it('counts what is waiting and what keeps failing', async () => {
    mocks.rows.count.mockResolvedValueOnce(5).mockResolvedValueOnce(1);
    expect(await countStorageDeletions()).toEqual({ pending: 5, failing: 1 });
  });
});
