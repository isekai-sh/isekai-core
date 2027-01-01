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

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { startStuckJobRecovery } from './stuck-job-recovery';

// Mock node-cron
const mockSchedule = vi.fn();
vi.mock('node-cron', () => ({
  default: {
    schedule: (...args: any[]) => mockSchedule(...args),
  },
}));

// Mock deviation-publisher
const mockScheduleDeviation = vi.fn();
const mockGetJob = vi.fn();
vi.mock('../queues/deviation-publisher.js', () => ({
  deviationPublisherQueue: { getJob: (...args: any[]) => mockGetJob(...args) },
  scheduleDeviation: (...args: any[]) => mockScheduleDeviation(...args),
}));

// Mock storage-cleanup
const mockQueueStorageCleanup = vi.fn();
vi.mock('../queues/storage-cleanup.js', () => ({
  queueStorageCleanup: (...args: any[]) => mockQueueStorageCleanup(...args),
}));

// Mock prisma
vi.mock('../db/index.js', async () => {
  const actual = await vi.importActual('../db/index.js');
  return {
    ...actual,
    prisma: {
      deviation: {
        findMany: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
        delete: vi.fn(),
      },
      deviationFile: {
        count: vi.fn(),
      },
      user: {
        findUnique: vi.fn(),
      },
      $transaction: vi.fn(),
    },
  };
});

describe('stuck-job-recovery', () => {
  let prisma: any;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.useFakeTimers();

    const db = await import('../db/index.js');
    prisma = db.prisma;

    // By default, mock user exists for most tests
    prisma.user.findUnique.mockResolvedValue({ id: 'user-1' });
    mockGetJob.mockResolvedValue(undefined);
    prisma.deviation.updateMany.mockResolvedValue({ count: 1 });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe('recoverStuckJobs', () => {
    it('should return early when no stuck jobs found', async () => {
      prisma.deviation.findMany.mockResolvedValueOnce([]);

      // Trigger via cron
      startStuckJobRecovery();
      await vi.advanceTimersByTimeAsync(5000); // Trigger initial recovery

      expect(console.log).toHaveBeenCalledWith('[Stuck Job Recovery] No stuck jobs found');
    });

    it('should complete ghost publish (Case 1: has deviationId)', async () => {
      const mockDeviation = {
        id: 'dev-1',
        userId: 'user-1',
        uploadMode: 'single',
        deviationId: 'da-123',
        deviationUrl: 'https://deviantart.com/deviation/123',
        executionLockId: 'lock-1',
        executionLockedAt: new Date(),
        user: { id: 'user-1' },
      };

      prisma.deviation.findMany.mockResolvedValueOnce([mockDeviation]);

      // Mock transaction
      const mockTx = {
        deviation: {
          update: vi.fn().mockResolvedValue({}),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        deviationFile: {
          count: vi.fn().mockResolvedValue(1),
        },
      };
      prisma.$transaction.mockImplementation(async (cb: any) => cb(mockTx));

      prisma.deviation.update.mockResolvedValue({}); // For releasing lock
      mockQueueStorageCleanup.mockResolvedValue({});

      startStuckJobRecovery();
      await vi.advanceTimersByTimeAsync(5000); // Trigger initial recovery

      // Should release lock first
      expect(prisma.deviation.update).toHaveBeenCalledWith({
        where: { id: 'dev-1' },
        data: {
          executionLockId: null,
          executionLockedAt: null,
          updatedAt: expect.any(Date),
        },
      });

      // Should complete ghost publish
      expect(mockTx.deviation.update).toHaveBeenCalledWith({
        where: { id: 'dev-1' },
        data: {
          status: 'published',
          publishedAt: expect.any(Date),
          errorMessage: null,
          updatedAt: expect.any(Date),
        },
      });

      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('Completing ghost publish'));
    });

    it.each([
      ['with a Sta.sh item', 'stash-123'],
      ['before the upload finished', null],
    ])('should reset and retry a publish interrupted %s (Case 2)', async (_name, stashItemId) => {
      const actualPublishAt = new Date('2025-01-01T10:00:00Z');
      const mockDeviation = {
        id: 'dev-1',
        userId: 'user-1',
        status: 'publishing',
        scheduledAt: actualPublishAt,
        actualPublishAt,
        uploadMode: 'single',
        stashItemId,
        deviationId: null,
        retryCount: 2,
        executionLockId: null,
        user: { id: 'user-1' },
      };

      prisma.deviation.findMany.mockResolvedValueOnce([mockDeviation]);
      prisma.deviation.update.mockResolvedValue({});
      mockScheduleDeviation.mockResolvedValue({});

      startStuckJobRecovery();
      await vi.advanceTimersByTimeAsync(5000); // Trigger initial recovery

      expect(prisma.deviation.updateMany).toHaveBeenCalledWith({
        where: { id: 'dev-1', status: 'publishing' },
        data: {
          status: 'scheduled',
          scheduledAt: actualPublishAt,
          actualPublishAt,
          errorMessage: 'Job was stuck and has been automatically retried',
          updatedAt: expect.any(Date),
        },
      });

      expect(mockScheduleDeviation).toHaveBeenCalledWith(
        'dev-1',
        'user-1',
        expect.any(Date),
        'single'
      );

      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('Reset and queued retry'));
    });

    it('should skip retry if retryCount >= 7 (Case 2 fallthrough to Case 3)', async () => {
      const mockDeviation = {
        id: 'dev-1',
        userId: 'user-1',
        uploadMode: 'single',
        stashItemId: 'stash-123',
        deviationId: null,
        retryCount: 7, // Too many retries
        executionLockId: null,
        user: { id: 'user-1' },
      };

      prisma.deviation.findMany.mockResolvedValueOnce([mockDeviation]);

      startStuckJobRecovery();
      await vi.advanceTimersByTimeAsync(5000); // Trigger initial recovery

      // Should reset to draft instead
      expect(prisma.deviation.updateMany).toHaveBeenCalledWith({
        where: { id: 'dev-1', status: { in: ['scheduled', 'uploading', 'publishing'] } },
        data: {
          status: 'draft',
          scheduledAt: null,
          actualPublishAt: null,
          jitterSeconds: 0,
          errorMessage: 'Publishing stopped after 7 tries that did not finish. Please try again.',
          stashOnly: false,
          executionLockId: null,
          executionLockedAt: null,
          updatedAt: expect.any(Date),
        },
      });

      expect(mockScheduleDeviation).not.toHaveBeenCalled();
      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('Reset to draft'));
    });

    it('dates an undated post it retries, so past-due recovery can see it', async () => {
      prisma.deviation.findMany.mockResolvedValueOnce([
        {
          id: 'dev-1',
          userId: 'user-1',
          status: 'publishing',
          retryCount: 0,
          actualPublishAt: null,
        },
      ]);

      startStuckJobRecovery();
      await vi.advanceTimersByTimeAsync(5000);

      expect(prisma.deviation.updateMany.mock.calls[0][0].data).toMatchObject({
        scheduledAt: expect.any(Date),
        actualPublishAt: expect.any(Date),
      });
    });

    it('does not revive a post that was cancelled in the meantime', async () => {
      prisma.deviation.findMany.mockResolvedValueOnce([
        { id: 'dev-1', userId: 'user-1', status: 'scheduled', retryCount: 0 },
      ]);
      prisma.deviation.updateMany.mockResolvedValueOnce({ count: 0 });

      startStuckJobRecovery();
      await vi.advanceTimersByTimeAsync(5000);

      expect(mockScheduleDeviation).not.toHaveBeenCalled();
    });

    it.each(['waiting', 'prioritized', 'delayed', 'active'])(
      'leaves a post alone while its job is %s',
      async (state) => {
        prisma.deviation.findMany.mockResolvedValueOnce([
          { id: 'dev-1', userId: 'user-1', status: 'publishing', executionLockId: 'lock-1' },
        ]);
        mockGetJob.mockResolvedValueOnce({ getState: vi.fn().mockResolvedValue(state) });

        startStuckJobRecovery();
        await vi.advanceTimersByTimeAsync(5000);

        expect(mockGetJob).toHaveBeenCalledWith('deviation-dev-1');
        expect(prisma.deviation.update).not.toHaveBeenCalled();
        expect(prisma.deviation.updateMany).not.toHaveBeenCalled();
        expect(mockScheduleDeviation).not.toHaveBeenCalled();
      }
    );

    it('leaves drafts, failed and published posts with a stale lock alone', async () => {
      prisma.deviation.findMany.mockResolvedValueOnce([]);

      startStuckJobRecovery();
      await vi.advanceTimersByTimeAsync(5000);

      const [staleLock] = prisma.deviation.findMany.mock.calls[0][0].where.OR;
      expect(staleLock).toMatchObject({
        status: { in: ['scheduled', 'uploading', 'publishing'] },
        executionLockId: { not: null },
      });
    });

    it('should handle errors during recovery', async () => {
      const mockDeviation = {
        id: 'dev-1',
        userId: 'user-1',
        uploadMode: 'single',
        deviationId: null,
        stashItemId: null,
        executionLockId: null,
        user: { id: 'user-1' },
      };

      prisma.deviation.findMany.mockResolvedValueOnce([mockDeviation]);
      prisma.deviation.updateMany.mockRejectedValueOnce(new Error('Database error'));

      startStuckJobRecovery();
      await vi.advanceTimersByTimeAsync(5000); // Trigger initial recovery

      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining('Failed to recover deviation dev-1'),
        expect.any(Error)
      );
    });

    it('should warn when failure rate is high', async () => {
      const mockDeviations = Array.from({ length: 10 }, (_, i) => ({
        id: `dev-${i}`,
        userId: `user-${i}`,
        uploadMode: 'single',
        deviationId: null,
        stashItemId: null,
        executionLockId: null,
        user: { id: `user-${i}` },
      }));

      prisma.deviation.findMany.mockResolvedValueOnce(mockDeviations);
      // Mock all users exist
      for (let i = 0; i < 10; i++) {
        prisma.user.findUnique.mockResolvedValueOnce({ id: `user-${i}` });
      }
      // First 7 succeed, last 3 fail
      prisma.deviation.updateMany
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 1 })
        .mockRejectedValue(new Error('Database error'));

      startStuckJobRecovery();
      await vi.advanceTimersByTimeAsync(5000); // Trigger initial recovery

      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining('WARNING: High failure rate')
      );
    });

    it('should handle critical errors gracefully', async () => {
      prisma.deviation.findMany.mockRejectedValueOnce(new Error('Database error'));

      startStuckJobRecovery();
      await vi.advanceTimersByTimeAsync(5000); // Trigger initial recovery

      expect(console.error).toHaveBeenCalledWith(
        '[Stuck Job Recovery] Critical error in recovery process:',
        expect.any(Error)
      );
    });

    it('should release lock only if present', async () => {
      const mockDeviation = {
        id: 'dev-1',
        userId: 'user-1',
        uploadMode: 'single',
        deviationId: null,
        stashItemId: null,
        executionLockId: null, // No lock
        user: { id: 'user-1' },
      };

      prisma.deviation.findMany.mockResolvedValueOnce([mockDeviation]);
      prisma.deviation.update.mockResolvedValue({});

      startStuckJobRecovery();
      await vi.advanceTimersByTimeAsync(5000); // Trigger initial recovery

      // Should not attempt to release lock
      expect(console.log).not.toHaveBeenCalledWith(expect.stringContaining('Releasing stale lock'));
    });

    it('should handle multiple deviations', async () => {
      const mockDeviations = [
        {
          id: 'dev-1',
          userId: 'user-1',
          uploadMode: 'single',
          deviationId: 'da-1',
          deviationUrl: 'url-1',
          executionLockId: null,
          user: { id: 'user-1' },
        },
        {
          id: 'dev-2',
          userId: 'user-2',
          uploadMode: 'single',
          stashItemId: 'stash-2',
          deviationId: null,
          retryCount: 1,
          executionLockId: null,
          user: { id: 'user-2' },
        },
      ];

      prisma.deviation.findMany.mockResolvedValueOnce(mockDeviations);
      // Mock both users exist
      prisma.user.findUnique
        .mockResolvedValueOnce({ id: 'user-1' })
        .mockResolvedValueOnce({ id: 'user-2' });

      // Mock transaction for ghost publish
      const mockTx = {
        deviation: {
          update: vi.fn().mockResolvedValue({}),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        deviationFile: {
          count: vi.fn().mockResolvedValue(1),
        },
      };
      prisma.$transaction.mockImplementation(async (cb: any) => cb(mockTx));

      prisma.deviation.update.mockResolvedValue({});
      mockQueueStorageCleanup.mockResolvedValue({});
      mockScheduleDeviation.mockResolvedValue({});

      startStuckJobRecovery();
      await vi.advanceTimersByTimeAsync(5000); // Trigger initial recovery

      expect(console.log).toHaveBeenCalledWith(
        '[Stuck Job Recovery] Recovery complete: 2 recovered, 0 failed'
      );
    });

    it('should delete orphaned deviation when user is deleted', async () => {
      const mockDeviation = {
        id: 'dev-1',
        userId: 'deleted-user',
        uploadMode: 'single',
        deviationId: null,
        stashItemId: null,
        executionLockId: null,
        user: { id: 'deleted-user' },
      };

      prisma.deviation.findMany.mockResolvedValueOnce([mockDeviation]);
      // Mock user does NOT exist
      prisma.user.findUnique.mockResolvedValueOnce(null);
      prisma.deviation.delete.mockResolvedValue({});

      startStuckJobRecovery();
      await vi.advanceTimersByTimeAsync(5000); // Trigger initial recovery

      // Should delete the orphaned deviation
      expect(prisma.deviation.delete).toHaveBeenCalledWith({
        where: { id: 'dev-1' },
      });

      expect(console.log).toHaveBeenCalledWith(
        expect.stringContaining('Skipping stuck job for deleted user')
      );
      expect(console.log).toHaveBeenCalledWith(
        expect.stringContaining('Deleted orphaned deviation')
      );
    });
  });

  describe('startStuckJobRecovery', () => {
    it('should schedule cron job to run every 15 minutes', () => {
      startStuckJobRecovery();

      expect(mockSchedule).toHaveBeenCalledWith('*/15 * * * *', expect.any(Function));
      expect(console.log).toHaveBeenCalledWith(
        '[Stuck Job Recovery] Cron job started (runs every 15 minutes)'
      );
    });

    it('should run initial recovery after 5 seconds', async () => {
      prisma.deviation.findMany.mockResolvedValue([]);

      startStuckJobRecovery();

      // Fast-forward 5 seconds
      await vi.advanceTimersByTimeAsync(5000);

      expect(console.log).toHaveBeenCalledWith(
        '[Stuck Job Recovery] Running initial recovery check...'
      );
      expect(prisma.deviation.findMany).toHaveBeenCalled();
    });

    it('should handle errors in initial recovery', async () => {
      prisma.deviation.findMany.mockRejectedValueOnce(new Error('Database error'));

      startStuckJobRecovery();

      await vi.advanceTimersByTimeAsync(5000);

      // Error is caught and logged
      expect(console.error).toHaveBeenCalled();
    });
  });
});
