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
import { markFailed, returnToDraft, stopPublishing } from './post-state.js';

const unscheduled = {
  scheduledAt: null,
  actualPublishAt: null,
  jitterSeconds: 0,
  scheduledByAgentKeyId: null,
};

describe('post state', () => {
  it('clears the schedule on every return to draft', () => {
    expect(returnToDraft('Queue is down')).toEqual({
      status: 'draft',
      stashOnly: false,
      ...unscheduled,
      errorMessage: 'Queue is down',
    });
    expect(returnToDraft(null)).toMatchObject({ errorMessage: null });
  });

  it('leaves the saved error alone when none is given', () => {
    expect(returnToDraft()).not.toHaveProperty('errorMessage');
  });

  it('clears the schedule when a post fails', () => {
    expect(markFailed('Title too long')).toEqual({
      status: 'failed',
      ...unscheduled,
      errorMessage: 'Title too long',
      failedAt: expect.any(Date),
    });
  });

  describe('a post that is given up', () => {
    const stop = async (stashOnly: boolean) => {
      const prisma = {
        deviation: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
        subscriptionQueue: { updateMany: vi.fn() },
        automationExecutionLog: { updateMany: vi.fn() },
      };
      await stopPublishing(prisma as any, { id: 'post', stashOnly }, 'Title too long');
      return {
        post: prisma.deviation.updateMany.mock.calls[0][0].data,
        subscription: prisma.subscriptionQueue.updateMany.mock.calls[0]?.[0],
        run: prisma.automationExecutionLog.updateMany.mock.calls[0]?.[0],
      };
    };

    it('waits as failed, where no automation picks it up', async () => {
      const { post, subscription } = await stop(false);

      expect(post).toMatchObject({
        status: 'failed',
        errorMessage: 'Title too long',
        executionLockId: null,
      });
      expect(subscription).toBeUndefined();
    });

    it('stays a private copy, which a retry does not make public, with the reason on its run', async () => {
      const { post, subscription, run } = await stop(true);

      expect(post).toMatchObject({ status: 'failed', ...unscheduled });
      expect(post).not.toHaveProperty('stashOnly');
      expect(run.data).toMatchObject({ reasonCode: 'upload_failed' });
      expect(subscription).toMatchObject({
        where: { deviationId: 'post', status: 'pending' },
        data: { status: 'failed', errorMessage: 'Title too long' },
      });
    });
  });
});
