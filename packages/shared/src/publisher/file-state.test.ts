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

import { describe, expect, it, vi } from 'vitest';
import { filesToPublish, isFullyLive, mayBeLive } from './file-state.js';
import { stopAsMayBeLive } from './post-state.js';
import { savePublished } from './save-published.js';

const files = (...states: string[]) =>
  states.map((publishState, sortOrder) => ({
    id: `file-${sortOrder + 1}`,
    sortOrder,
    createdAt: new Date(),
    publishState,
  })) as any[];
const ids = (rows: { id: string }[]) => rows.map(({ id }) => id);

describe('file states', () => {
  it.each([
    [['pending', 'failed', 'published'], false],
    [['published', 'started'], true],
    [['unknown'], true],
    [[], false],
  ])('%j may be live: %s', (states, expected) => {
    expect(mayBeLive(files(...states))).toBe(expected);
  });

  it('needs every file in multiple mode and only the first in single mode', () => {
    const post = files('published', 'pending').reverse();

    expect(ids(filesToPublish(post, 'multiple'))).toEqual(['file-1', 'file-2']);
    expect(ids(filesToPublish(post, 'single'))).toEqual(['file-1']);
    expect(isFullyLive(post, 'multiple')).toBe(false);
    expect(isFullyLive(post, 'single')).toBe(true);
    expect(isFullyLive([], 'single')).toBe(false);
  });

  it('does not send another file of a single-mode post after a reorder', () => {
    expect(ids(filesToPublish(files('pending', 'published'), 'single'))).toEqual(['file-2']);
  });
});

describe('stopAsMayBeLive', () => {
  it('leaves the post as failed with its file marked unknown', async () => {
    const table = () => ({ updateMany: vi.fn() });
    const prisma: any = {
      deviation: table(),
      deviationFile: table(),
      subscriptionQueue: table(),
      $transaction: vi.fn(),
    };

    await stopAsMayBeLive(prisma, { id: 'post' });

    expect(prisma.deviationFile.updateMany.mock.calls[0][0].data).toEqual({
      publishState: 'unknown',
    });
    expect(prisma.deviation.updateMany.mock.calls[0][0].data).toMatchObject({
      status: 'failed',
      scheduledAt: null,
      executionLockId: null,
    });
    expect(prisma.$transaction).toHaveBeenCalledOnce();
  });
});

describe('savePublished', () => {
  it('commits the post before it touches the sale queue', async () => {
    const tx = { deviation: { update: vi.fn() } };
    const prisma: any = {
      $transaction: vi
        .fn()
        .mockImplementationOnce((work: any) => work(tx))
        .mockRejectedValueOnce(new Error('Sale queue is broken')),
    };
    const logger = { info: vi.fn(), warn: vi.fn() };
    const post: any = { id: 'post', automationId: 'automation' };

    await savePublished(prisma, post, { deviationId: null, url: 'link' }, logger);

    expect(tx.deviation.update.mock.calls[0][0].data).toMatchObject({
      status: 'published',
      deviationId: null,
      deviationUrl: 'link',
    });
    expect(logger.warn).toHaveBeenCalledOnce();
  });
});
