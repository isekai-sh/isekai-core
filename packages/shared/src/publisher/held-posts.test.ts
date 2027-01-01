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

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Job } from 'bullmq';
import type { PrismaClient } from '@prisma/client';
import { holdPost, letGoOfPost, releaseHeldPosts, type HeldPost } from './held-posts.js';

const updateMany = vi.fn();
const count = vi.fn();
const moveToDelayed = vi.fn();
const prisma = {
  deviation: { updateMany },
  deviationFile: { count },
} as unknown as PrismaClient;
let post: HeldPost;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  updateMany.mockResolvedValue({ count: 1 });
  post = holdPost({ token: 'token', moveToDelayed } as unknown as Job, 'post', 'lock');
  post.isTryCounted = true;
});
afterEach(() => {
  letGoOfPost(post);
  vi.restoreAllMocks();
});

const giveBackTry = expect.objectContaining({ data: { retryCount: { decrement: 1 } } });

it('hands over a post that may be live, and keeps the try', async () => {
  count.mockResolvedValue(1);
  await releaseHeldPosts(prisma);

  expect(updateMany).toHaveBeenCalledWith(
    expect.objectContaining({ where: { id: 'post', executionLockId: 'lock' } })
  );
  expect(updateMany).not.toHaveBeenCalledWith(giveBackTry);
  expect(moveToDelayed).toHaveBeenCalledWith(expect.any(Number), 'token');
});

it('does not use up a try when nothing was sent', async () => {
  count.mockResolvedValue(0);
  await releaseHeldPosts(prisma);

  expect(updateMany).toHaveBeenCalledWith(giveBackTry);
  // The lock is gone before the files are looked at, so no call can start after that
  expect(updateMany.mock.invocationCallOrder[0]).toBeLessThan(count.mock.invocationCallOrder[0]);
  expect(moveToDelayed).toHaveBeenCalledTimes(1);
});

it('does not give back a try that was not counted yet', async () => {
  post.isTryCounted = false;
  count.mockResolvedValue(0);
  await releaseHeldPosts(prisma);
  expect(updateMany).not.toHaveBeenCalledWith(giveBackTry);
});

it('leaves a post alone that finished in the meantime', async () => {
  updateMany.mockResolvedValue({ count: 0 });
  await releaseHeldPosts(prisma);
  expect(moveToDelayed).not.toHaveBeenCalled();
});

it('gives up the other posts when one fails', async () => {
  count.mockResolvedValue(0);
  const other = holdPost({ token: 'b', moveToDelayed } as unknown as Job, 'other', 'lock-b');
  updateMany.mockRejectedValueOnce(new Error('no database'));
  await releaseHeldPosts(prisma);
  expect(moveToDelayed).toHaveBeenCalledTimes(1);
  expect(moveToDelayed).toHaveBeenCalledWith(expect.any(Number), 'b');
  letGoOfPost(other);
});
