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
import {
  abandonUpload,
  claimUpload,
  deleteFiles,
  deletePosts,
  queueStorageDeletions,
  reserveUpload,
} from './deletions.js';

// How these behave on a real database is tested in the two apps (*.postgres.test.ts)
const tx = {
  $executeRaw: vi.fn(),
  $queryRaw: vi.fn(),
  deviation: { findMany: vi.fn(), deleteMany: vi.fn() },
  deviationFile: { findMany: vi.fn(), deleteMany: vi.fn() },
  storageDeletion: { create: vi.fn(), deleteMany: vi.fn(), updateMany: vi.fn() },
};
const db = tx as never;
const queued = () => tx.$executeRaw.mock.calls.flatMap(([, , keys]) => keys as string[]);

beforeEach(() => {
  vi.resetAllMocks();
});

describe('storage deletions', () => {
  it('queues each key once, in order and in batches', async () => {
    const keys = Array.from({ length: 1500 }, (_, index) => `key-${1500 - index}`);
    await queueStorageDeletions(db, [...keys, ...keys]);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
    expect(queued()).toEqual([...keys].sort());
  });

  it('queues the image, its variants and all thumbnails before it removes a file', async () => {
    tx.deviationFile.findMany.mockResolvedValue([
      { storageKey: 'a.png', variants: [{ storageKey: 'a-old.webp' }] },
    ]);
    tx.deviationFile.deleteMany.mockResolvedValue({ count: 1 });

    expect(await deleteFiles(db, ['file'])).toBe(1);

    expect(queued()).toHaveLength(7);
    expect(queued()).toEqual(
      expect.arrayContaining([
        'a.png',
        'a-old.webp',
        'a.png.derivatives/thumb/v1/128.webp',
        'a.png.derivatives/thumb/v1/1200.webp',
      ])
    );
  });

  it('spares the object that is kept, and queues it once its post is removed', async () => {
    const kept = 'a.png.derivatives/thumb/v1/400.webp';
    tx.deviationFile.findMany.mockResolvedValue([{ storageKey: 'a.png', variants: [] }]);
    tx.deviationFile.deleteMany.mockResolvedValue({ count: 1 });
    await deleteFiles(db, ['file'], kept);
    expect(queued()).toHaveLength(5);
    expect(queued()).not.toContain(kept);

    tx.deviation.findMany.mockResolvedValue([{ id: 'post', thumbnailKey: kept, files: [] }]);
    await deletePosts(db, { id: 'post' });
    expect(queued()).toContain(kept);
  });

  it('removes only the posts that still match once they are locked', async () => {
    tx.deviation.findMany
      .mockResolvedValueOnce([{ id: 'kept' }, { id: 'gone' }])
      .mockResolvedValueOnce([{ id: 'gone', files: [] }]);

    const result = await deletePosts(db, { status: 'review' });

    expect(result).toEqual({ postIds: ['gone'], files: 0 });
    expect(tx.deviation.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { AND: [{ id: { in: ['gone', 'kept'] } }, { status: 'review' }] },
      })
    );
    expect(tx.deviation.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['gone'] } } });
  });

  it('claims an upload only before its deletion was tried or is due', async () => {
    await reserveUpload(db, 'key', 1000);
    expect(tx.storageDeletion.create).toHaveBeenCalledOnce();

    tx.storageDeletion.deleteMany.mockResolvedValueOnce({ count: 1 });
    expect(await claimUpload(db, 'key')).toBe(true);
    expect(tx.storageDeletion.deleteMany).toHaveBeenCalledWith({
      where: { storageKey: 'key', attempts: 0, nextAttemptAt: { gt: expect.any(Date) } },
    });

    tx.storageDeletion.deleteMany.mockResolvedValueOnce({ count: 0 });
    expect(await claimUpload(db, 'key')).toBe(false);

    await abandonUpload(db, 'key');
    expect(tx.storageDeletion.updateMany).toHaveBeenCalledOnce();
  });
});
