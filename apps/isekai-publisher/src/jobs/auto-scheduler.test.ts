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

// Mock node-cron
const mockCronSchedule = vi.fn();
vi.mock('node-cron', () => ({
  default: {
    schedule: (...args: any[]) => mockCronSchedule(...args),
  },
}));

// Mock scheduleDeviation
const mockScheduleDeviation = vi.fn();
vi.mock('../queues/deviation-publisher.js', () => ({
  scheduleDeviation: (...args: any[]) => mockScheduleDeviation(...args),
}));

// Mock prisma
const mockPrismaAutomationFindMany = vi.fn();
const mockPrismaAutomationFindUnique = vi.fn();
const mockPrismaAutomationUpdateMany = vi.fn();
const mockPrismaDeviationFindMany = vi.fn();
const mockPrismaDeviationUpdateMany = vi.fn();
const mockPrismaAutomationExecutionLogAggregate = vi.fn();
const mockPrismaAutomationExecutionLogCreate = vi.fn();
const mockPrismaAutomationScheduleOccurrenceCreateMany = vi.fn();
const mockPrismaSubscriptionQueueCreateMany = vi.fn();
const mockPrismaSubscriptionQueueCreate = vi.fn();
const mockPrismaTransaction = vi.fn();

// When rules run is tested in schedule.test.ts and, against a real database, in
// auto-scheduler.postgres.test.ts. Here every rule is due.
const withDueRules = (automation: any) => ({
  ...automation,
  scheduleRules: automation.scheduleRules?.map((rule: any) => ({
    automationId: automation.id,
    nextRunAt: new Date(),
    nextRunTimezone: 'UTC',
    updatedAt: new Date(),
    ...rule,
  })),
});

const mockPrismaRuleUpdateMany = vi.fn();
const mockPrismaAutomationExecutionLogUpdate = vi.fn();

vi.mock('../db/index.js', () => {
  const tables = {
    automation: {
      findMany: async (...args: any[]) =>
        (await mockPrismaAutomationFindMany(...args)).map(withDueRules),
      findUnique: mockPrismaAutomationFindUnique,
      updateMany: mockPrismaAutomationUpdateMany,
    },
    automationScheduleRule: {
      findMany: async () => [],
      updateMany: mockPrismaRuleUpdateMany,
    },
    deviation: {
      findMany: mockPrismaDeviationFindMany,
      updateMany: mockPrismaDeviationUpdateMany,
    },
    automationExecutionLog: {
      aggregate: mockPrismaAutomationExecutionLogAggregate,
      create: async (...args: any[]) => {
        await mockPrismaAutomationExecutionLogCreate(...args);
        return { id: 'log-1' };
      },
      update: mockPrismaAutomationExecutionLogUpdate,
    },
    automationScheduleOccurrence: {
      createMany: mockPrismaAutomationScheduleOccurrenceCreateMany,
    },
    subscriptionQueue: {
      createMany: mockPrismaSubscriptionQueueCreateMany,
      create: mockPrismaSubscriptionQueueCreate,
    },
  };
  return {
    prisma: {
      ...tables,
      // A test may replace some tables of a transaction
      $transaction: (callback: any) =>
        mockPrismaTransaction((tx: any) => callback({ ...tables, ...tx })),
    },
  };
});

describe('auto-scheduler', () => {
  let consoleLogSpy: any;
  let consoleErrorSpy: any;
  let mathRandomSpy: any;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.useFakeTimers();

    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    // Mock Math.random for predictable tests
    mathRandomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    mockPrismaAutomationScheduleOccurrenceCreateMany.mockResolvedValue({ count: 1 });
    mockPrismaRuleUpdateMany.mockResolvedValue({ count: 1 });
    mockPrismaTransaction.mockImplementation(async (callback) => callback({}));

    // Reset modules to ensure clean imports
    await vi.resetModules();
  });

  afterEach(() => {
    vi.useRealTimers();
    consoleLogSpy?.mockRestore();
    consoleErrorSpy?.mockRestore();
    mathRandomSpy?.mockRestore();
  });

  describe('startAutoScheduler', () => {
    it('should schedule cron job to run every minute', async () => {
      const { startAutoScheduler } = await import('./auto-scheduler.js');
      startAutoScheduler();

      expect(mockCronSchedule).toHaveBeenCalledWith('* * * * *', expect.any(Function));
      expect(consoleLogSpy).toHaveBeenCalledWith(
        '[Auto-Scheduler] Cron job started (runs every minute)'
      );
    });

    it('should run initial check after 30 seconds', async () => {
      mockPrismaAutomationFindMany.mockResolvedValue([]);

      const { startAutoScheduler } = await import('./auto-scheduler.js');
      startAutoScheduler();

      // Advance timers by 30 seconds
      await vi.advanceTimersByTimeAsync(30000);

      expect(consoleLogSpy).toHaveBeenCalledWith('[Auto-Scheduler] Running initial check...');
      expect(mockPrismaAutomationFindMany).toHaveBeenCalled();
    });

    it('should handle errors in initial check', async () => {
      mockPrismaAutomationFindMany.mockRejectedValue(new Error('Database error'));

      const { startAutoScheduler } = await import('./auto-scheduler.js');
      startAutoScheduler();

      await vi.advanceTimersByTimeAsync(30000);

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        '[Auto-Scheduler] Critical error in scheduler:',
        expect.any(Error)
      );
    });

    it('should handle cron job execution errors', async () => {
      mockPrismaAutomationFindMany.mockRejectedValue(new Error('Cron error'));

      const { startAutoScheduler } = await import('./auto-scheduler.js');
      startAutoScheduler();

      const cronCallback = mockCronSchedule.mock.calls[0][1];
      await cronCallback();

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Critical error in scheduler:'),
        expect.any(Error)
      );
    });
  });

  describe('runSubscriptionAutomationBatch', () => {
    it('queues a locked operator batch through the subscription pipeline', async () => {
      const automation = {
        id: 'subscription-auto-1',
        userId: 'user-1',
        enabled: true,
        kind: 'subscription',
        subscriptionTierId: null,
        subscriptionTierName: 'Grande',
        subscriptionTargetTierNames: ['Tall', 'Grande'],
        subscriptionDryRun: false,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 0,
        user: { id: 'user-1', deviantArtAuthState: 'active' },
        scheduleRules: [],
        defaultValues: [],
      };
      mockPrismaAutomationFindUnique.mockResolvedValue(automation);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaDeviationFindMany.mockResolvedValue([{ id: 'verified-stash-draft' }]);
      mockPrismaSubscriptionQueueCreateMany.mockResolvedValue({ count: 1 });
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});

      const { runSubscriptionAutomationBatch } = await import('./auto-scheduler.js');
      await expect(runSubscriptionAutomationBatch(automation.id, 1)).resolves.toBe(1);

      expect(mockPrismaSubscriptionQueueCreateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: [
            expect.objectContaining({
              automationId: automation.id,
              targetTierName: 'Grande',
              targetTierNames: ['Grande', 'Tall'],
              requiresMultiTier: true,
              dryRun: false,
            }),
          ],
        })
      );
      expect(mockPrismaAutomationExecutionLogCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ triggeredByRuleType: 'manual_backfill' }),
        })
      );
      expect(mockPrismaAutomationUpdateMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: { isExecuting: false, lastExecutionLock: null },
        })
      );
    });
  });

  describe('runAutoScheduler', () => {
    it('should go on after an automation that cannot be locked', async () => {
      const mockAutomation = {
        id: 'auto-1',
        userId: 'user-1',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 60,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: false,
        saleQueuePresetId: null,
        user: { id: 'user-1' },
        scheduleRules: [],
        defaultValues: [],
        saleQueuePreset: null,
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation, mockAutomation]);
      mockPrismaAutomationUpdateMany.mockRejectedValue(new Error('Lock acquisition failed'));
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});

      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to process automation'),
        expect.any(Error)
      );
      expect(mockPrismaAutomationUpdateMany).toHaveBeenCalledTimes(2);
    });

    it('should handle critical errors gracefully', async () => {
      mockPrismaAutomationFindMany.mockRejectedValue(new Error('Database connection lost'));

      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        '[Auto-Scheduler] Critical error in scheduler:',
        expect.any(Error)
      );
    });
  });

  describe('processAutomation - lock acquisition', () => {
    it('should acquire execution lock successfully', async () => {
      const now = new Date('2025-01-01T12:00:00Z');
      vi.setSystemTime(now);

      const mockAutomation = {
        id: 'auto-1',
        userId: 'user-1',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 60,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: false,
        saleQueuePresetId: null,
        user: { id: 'user-1' },
        scheduleRules: [],
        defaultValues: [],
        saleQueuePreset: null,
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });

      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      expect(mockPrismaAutomationUpdateMany).toHaveBeenCalledWith({
        where: {
          id: 'auto-1',
          OR: [
            { isExecuting: false },
            { lastExecutionLock: null },
            { lastExecutionLock: { lt: new Date('2025-01-01T11:55:00Z') } },
          ],
        },
        data: {
          isExecuting: true,
          lastExecutionLock: expect.any(Date),
        },
      });
    });

    it('should skip automation if lock cannot be acquired', async () => {
      const mockAutomation = {
        id: 'auto-1',
        userId: 'user-1',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 60,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: false,
        saleQueuePresetId: null,
        user: { id: 'user-1' },
        scheduleRules: [],
        defaultValues: [],
        saleQueuePreset: null,
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 0 }); // Lock not acquired

      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('is already executing, skipping')
      );
    });

    it('should always release lock in finally block', async () => {
      const mockAutomation = {
        id: 'auto-1',
        userId: 'user-1',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 60,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: false,
        saleQueuePresetId: null,
        user: { id: 'user-1' },
        scheduleRules: [],
        defaultValues: [],
        saleQueuePreset: null,
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });

      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      // Verify lock was released
      expect(mockPrismaAutomationUpdateMany).toHaveBeenLastCalledWith({
        where: { id: 'auto-1', lastExecutionLock: expect.any(Date) },
        data: {
          isExecuting: false,
          lastExecutionLock: null,
        },
      });
    });
  });

  describe('subscription automations', () => {
    it('queues Sta.sh-ready drafts for a subscription workflow without scheduling another upload', async () => {
      const mockAutomation = {
        id: 'auto-subscription',
        userId: 'user-1',
        kind: 'subscription',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 0,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: false,
        saleQueuePresetId: null,
        subscriptionTierId: null,
        subscriptionTierName: 'Premium',
        subscriptionDryRun: true,
        user: { id: 'user-1' },
        scheduleRules: [
          {
            id: 'rule-subscription',
            type: 'fixed_interval',
            intervalMinutes: 60,
            deviationsPerInterval: 1,
            enabled: true,
            priority: 1,
            daysOfWeek: null,
          },
        ],
        defaultValues: [],
        saleQueuePreset: null,
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaDeviationFindMany.mockResolvedValue([{ id: 'stashed-1' }]);
      mockPrismaSubscriptionQueueCreateMany.mockResolvedValue({ count: 1 });
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});
      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      expect(mockPrismaDeviationFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ userId: 'user-1', status: 'draft' }),
          orderBy: { stashedAt: 'asc' },
        })
      );
      expect(mockPrismaSubscriptionQueueCreateMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            automationId: 'auto-subscription',
            deviationId: 'stashed-1',
            targetTierName: 'Premium',
            dryRun: true,
          }),
        ],
        skipDuplicates: true,
      });
      expect(mockScheduleDeviation).not.toHaveBeenCalled();
    });

    it('stages a fresh draft for Sta.sh before its dry-run browser job', async () => {
      const mockAutomation = {
        id: 'auto-tall',
        userId: 'user-1',
        kind: 'subscription',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 0,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: false,
        saleQueuePresetId: null,
        subscriptionTierId: null,
        subscriptionTierName: 'Tall',
        subscriptionDryRun: true,
        user: { id: 'user-1' },
        scheduleRules: [
          {
            id: 'rule-tall',
            type: 'fixed_interval',
            intervalMinutes: 60,
            deviationsPerInterval: 1,
            enabled: true,
            priority: 1,
            daysOfWeek: null,
          },
        ],
        defaultValues: [
          {
            id: 'default-description',
            fieldName: 'description',
            value: 'Subscriber preview copy',
            applyIfEmpty: true,
          },
        ],
        saleQueuePreset: null,
      };
      const draft = {
        id: 'draft-1',
        userId: 'user-1',
        status: 'draft',
        scheduledAt: null,
        executionVersion: 0,
        uploadMode: 'single',
        files: [{ id: 'file-1' }],
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaDeviationFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([draft]);
      mockPrismaDeviationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaSubscriptionQueueCreate.mockResolvedValue({});
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});
      mockPrismaTransaction.mockImplementation(async (callback: any) =>
        callback({
          deviation: {
            updateMany: mockPrismaDeviationUpdateMany,
          },
          subscriptionQueue: { create: mockPrismaSubscriptionQueueCreate },
        })
      );
      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      expect(mockPrismaSubscriptionQueueCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({ deviationId: 'draft-1', targetTierName: 'Tall' }),
      });
      expect(mockPrismaDeviationUpdateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            description: 'Subscriber preview copy',
            status: 'scheduled',
            stashOnly: true,
          }),
        })
      );
      expect(mockScheduleDeviation).toHaveBeenCalledWith(
        'draft-1',
        'user-1',
        expect.any(Date),
        'single'
      );
    });

    it('routes a fresh live-automation draft through the dry-run gate first', async () => {
      const mockAutomation = {
        id: 'auto-live-tall',
        userId: 'user-1',
        kind: 'subscription',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 0,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: false,
        saleQueuePresetId: null,
        subscriptionTierId: null,
        subscriptionTierName: 'Tall',
        subscriptionDryRun: false,
        user: { id: 'user-1' },
        scheduleRules: [
          {
            id: 'rule-live-tall',
            type: 'fixed_interval',
            intervalMinutes: 60,
            deviationsPerInterval: 1,
            enabled: true,
            priority: 1,
            daysOfWeek: null,
          },
        ],
        defaultValues: [],
        saleQueuePreset: null,
      };
      const draft = {
        id: 'fresh-live-1',
        userId: 'user-1',
        status: 'draft',
        scheduledAt: null,
        executionVersion: 0,
        uploadMode: 'single',
        files: [{ id: 'file-1' }],
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaDeviationFindMany
        .mockResolvedValueOnce([]) // no live-ready verified Sta.sh item
        .mockResolvedValueOnce([]) // no unverified Sta.sh item
        .mockResolvedValueOnce([draft]); // fresh Core draft
      mockPrismaDeviationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaSubscriptionQueueCreate.mockResolvedValue({});
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});
      mockPrismaTransaction.mockImplementation(async (callback: any) =>
        callback({
          deviation: {
            updateMany: mockPrismaDeviationUpdateMany,
          },
          subscriptionQueue: { create: mockPrismaSubscriptionQueueCreate },
        })
      );
      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      expect(mockPrismaSubscriptionQueueCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({
          automationId: 'auto-live-tall',
          deviationId: 'fresh-live-1',
          targetTierName: 'Tall',
          dryRun: true,
        }),
      });
      expect(mockScheduleDeviation).toHaveBeenCalledTimes(1);
    });
  });

  describe('selectDrafts - FIFO', () => {
    it('should select drafts in FIFO order (oldest first)', async () => {
      const now = new Date('2025-01-01T10:05:00Z');
      vi.setSystemTime(now);

      const mockDrafts = [
        {
          id: 'draft-1',
          userId: 'user-1',
          status: 'draft',
          scheduledAt: null,
          executionVersion: 1,
          files: [{ id: 'file-1' }],
          createdAt: new Date('2025-01-01T08:00:00Z'),
        },
        {
          id: 'draft-2',
          userId: 'user-1',
          status: 'draft',
          scheduledAt: null,
          executionVersion: 1,
          files: [{ id: 'file-2' }],
          createdAt: new Date('2025-01-01T09:00:00Z'),
        },
      ];

      const mockAutomation = {
        id: 'auto-1',
        userId: 'user-1',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 60,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: false,
        saleQueuePresetId: null,
        user: { id: 'user-1' },
        scheduleRules: [
          {
            id: 'rule-1',
            type: 'fixed_time',
            timeOfDay: '10:00',
            enabled: true,
            priority: 1,
            daysOfWeek: null,
          },
        ],
        defaultValues: [],
        saleQueuePreset: null,
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaDeviationFindMany.mockResolvedValue(mockDrafts);
      mockPrismaTransaction.mockImplementation(async (callback) => {
        return await callback({
          deviation: {
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
        });
      });
      mockScheduleDeviation.mockResolvedValue({});
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});

      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      expect(mockPrismaDeviationFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: { createdAt: 'asc' },
        })
      );
    });

    it('prefers curated drafts and falls back to uncurated drafts', async () => {
      vi.setSystemTime(new Date('2025-01-01T10:05:00Z'));
      const curatedDraft = {
        id: 'curated-draft',
        userId: 'user-1',
        status: 'draft',
        curationStatus: 'curated',
        scheduledAt: null,
        executionVersion: 1,
        files: [{ id: 'file-1' }],
      };
      const uncuratedDraft = {
        id: 'uncurated-draft',
        userId: 'user-1',
        status: 'draft',
        curationStatus: 'uncurated',
        scheduledAt: null,
        executionVersion: 1,
        files: [{ id: 'file-2' }],
      };
      const mockAutomation = {
        id: 'auto-1',
        userId: 'user-1',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 60,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: false,
        saleQueuePresetId: null,
        user: { id: 'user-1' },
        scheduleRules: [
          {
            id: 'rule-1',
            type: 'fixed_interval',
            intervalMinutes: 60,
            deviationsPerInterval: 2,
            enabled: true,
            priority: 1,
            daysOfWeek: null,
          },
        ],
        defaultValues: [],
        saleQueuePreset: null,
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaDeviationFindMany
        .mockResolvedValueOnce([curatedDraft])
        .mockResolvedValueOnce([uncuratedDraft]);
      mockPrismaTransaction.mockImplementation(async (callback) =>
        callback({
          deviation: {
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
        })
      );
      mockScheduleDeviation.mockResolvedValue({});
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});

      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      expect(mockPrismaDeviationFindMany).toHaveBeenCalledTimes(2);
      expect(mockPrismaDeviationFindMany.mock.calls[0][0].where.OR).toEqual(
        expect.arrayContaining([expect.objectContaining({ curationStatus: 'curated' })])
      );
      expect(mockPrismaDeviationFindMany.mock.calls[1][0].where.OR).toEqual(
        expect.arrayContaining([expect.objectContaining({ curationStatus: 'uncurated' })])
      );
      expect(mockScheduleDeviation.mock.calls.map(([id]) => id)).toEqual([
        'curated-draft',
        'uncurated-draft',
      ]);
    });
  });

  describe('selectDrafts - LIFO', () => {
    it('should select drafts in LIFO order (newest first)', async () => {
      const now = new Date('2025-01-01T10:05:00Z');
      vi.setSystemTime(now);

      const mockDrafts = [
        {
          id: 'draft-2',
          userId: 'user-1',
          status: 'draft',
          scheduledAt: null,
          executionVersion: 1,
          files: [{ id: 'file-2' }],
          createdAt: new Date('2025-01-01T09:00:00Z'),
        },
        {
          id: 'draft-1',
          userId: 'user-1',
          status: 'draft',
          scheduledAt: null,
          executionVersion: 1,
          files: [{ id: 'file-1' }],
          createdAt: new Date('2025-01-01T08:00:00Z'),
        },
      ];

      const mockAutomation = {
        id: 'auto-1',
        userId: 'user-1',
        enabled: true,
        draftSelectionMethod: 'lifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 60,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: false,
        saleQueuePresetId: null,
        user: { id: 'user-1' },
        scheduleRules: [
          {
            id: 'rule-1',
            type: 'fixed_time',
            timeOfDay: '10:00',
            enabled: true,
            priority: 1,
            daysOfWeek: null,
          },
        ],
        defaultValues: [],
        saleQueuePreset: null,
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaDeviationFindMany.mockResolvedValue(mockDrafts);
      mockPrismaTransaction.mockImplementation(async (callback) => {
        return await callback({
          deviation: {
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
        });
      });
      mockScheduleDeviation.mockResolvedValue({});
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});

      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      expect(mockPrismaDeviationFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: { createdAt: 'desc' },
        })
      );
    });
  });

  describe('selectDrafts - random', () => {
    it('should select drafts randomly from pool of 1000', async () => {
      const now = new Date('2025-01-01T10:05:00Z');
      vi.setSystemTime(now);

      const mockDrafts = [
        {
          id: 'draft-1',
          userId: 'user-1',
          status: 'draft',
          scheduledAt: null,
          executionVersion: 1,
          files: [{ id: 'file-1' }],
        },
      ];

      const mockAutomation = {
        id: 'auto-1',
        userId: 'user-1',
        enabled: true,
        draftSelectionMethod: 'random',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 60,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: false,
        saleQueuePresetId: null,
        user: { id: 'user-1' },
        scheduleRules: [
          {
            id: 'rule-1',
            type: 'fixed_time',
            timeOfDay: '10:00',
            enabled: true,
            priority: 1,
            daysOfWeek: null,
          },
        ],
        defaultValues: [],
        saleQueuePreset: null,
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaDeviationFindMany.mockResolvedValue(mockDrafts);
      mockPrismaTransaction.mockImplementation(async (callback) => {
        return await callback({
          deviation: {
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
        });
      });
      mockScheduleDeviation.mockResolvedValue({});
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});

      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      expect(mockPrismaDeviationFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          take: 1000,
        })
      );
    });
  });

  describe('selectDrafts - optimistic locking', () => {
    it('should use optimistic locking with executionVersion', async () => {
      const now = new Date('2025-01-01T10:05:00Z');
      vi.setSystemTime(now);

      const mockDraft = {
        id: 'draft-1',
        userId: 'user-1',
        status: 'draft',
        scheduledAt: null,
        executionVersion: 5,
        files: [{ id: 'file-1' }],
      };

      const mockAutomation = {
        id: 'auto-1',
        userId: 'user-1',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 60,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: false,
        saleQueuePresetId: null,
        user: { id: 'user-1' },
        scheduleRules: [
          {
            id: 'rule-1',
            type: 'fixed_time',
            timeOfDay: '10:00',
            enabled: true,
            priority: 1,
            daysOfWeek: null,
          },
        ],
        defaultValues: [],
        saleQueuePreset: null,
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaDeviationFindMany.mockResolvedValue([mockDraft]);

      const mockTxUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
      mockPrismaTransaction.mockImplementation(async (callback) => {
        return await callback({
          deviation: {
            updateMany: mockTxUpdateMany,
          },
        });
      });
      mockScheduleDeviation.mockResolvedValue({});
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});

      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      expect(mockTxUpdateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            executionVersion: 5,
          }),
          data: expect.objectContaining({
            executionVersion: { increment: 1 },
          }),
        })
      );
    });

    it('should skip draft when optimistic lock fails (count: 0)', async () => {
      const now = new Date('2025-01-01T10:05:00Z');
      vi.setSystemTime(now);

      const mockDraft = {
        id: 'draft-1',
        userId: 'user-1',
        status: 'draft',
        scheduledAt: null,
        executionVersion: 5,
        files: [{ id: 'file-1' }],
      };

      const mockAutomation = {
        id: 'auto-1',
        userId: 'user-1',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 60,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: false,
        saleQueuePresetId: null,
        user: { id: 'user-1' },
        scheduleRules: [
          {
            id: 'rule-1',
            type: 'fixed_time',
            timeOfDay: '10:00',
            enabled: true,
            priority: 1,
            daysOfWeek: null,
          },
        ],
        defaultValues: [],
        saleQueuePreset: null,
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaDeviationFindMany.mockResolvedValue([mockDraft]);

      mockPrismaTransaction.mockImplementation(async (callback) => {
        return await callback({
          deviation: {
            updateMany: vi.fn().mockResolvedValue({ count: 0 }), // Lock failed
          },
        });
      });
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});

      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      // A draft lost to someone else is not a failure, so we get "No drafts available"
      expect(consoleLogSpy).toHaveBeenCalledWith(expect.stringContaining('No drafts available'));
    });

    it('should handle lock error gracefully', async () => {
      const now = new Date('2025-01-01T10:05:00Z');
      vi.setSystemTime(now);

      const mockDraft = {
        id: 'draft-1',
        userId: 'user-1',
        status: 'draft',
        scheduledAt: null,
        executionVersion: 5,
        files: [{ id: 'file-1' }],
      };

      const mockAutomation = {
        id: 'auto-1',
        userId: 'user-1',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 60,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: false,
        saleQueuePresetId: null,
        user: { id: 'user-1' },
        scheduleRules: [
          {
            id: 'rule-1',
            type: 'fixed_time',
            timeOfDay: '10:00',
            enabled: true,
            priority: 1,
            daysOfWeek: null,
          },
        ],
        defaultValues: [],
        saleQueuePreset: null,
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaDeviationFindMany.mockResolvedValue([mockDraft]);
      mockPrismaTransaction
        .mockRejectedValue(new Error('Lock error'))
        .mockImplementationOnce(async (callback) => callback({})); // The claim of the run
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});

      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to schedule draft'),
        expect.any(Error)
      );
    });
  });

  describe('selectDrafts - no drafts available', () => {
    it('should log and return when no drafts are available', async () => {
      const now = new Date('2025-01-01T10:05:00Z');
      vi.setSystemTime(now);

      const mockAutomation = {
        id: 'auto-1',
        userId: 'user-1',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 60,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: false,
        saleQueuePresetId: null,
        user: { id: 'user-1' },
        scheduleRules: [
          {
            id: 'rule-1',
            type: 'fixed_time',
            timeOfDay: '10:00',
            enabled: true,
            priority: 1,
            daysOfWeek: null,
          },
        ],
        defaultValues: [],
        saleQueuePreset: null,
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaDeviationFindMany.mockResolvedValue([]);
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});

      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      expect(consoleLogSpy).toHaveBeenCalledWith(expect.stringContaining('No drafts available'));
      expect(mockPrismaAutomationExecutionLogUpdate).toHaveBeenLastCalledWith({
        where: { id: 'log-1' },
        data: { errorMessage: 'No drafts available' },
      });
    });
  });

  describe('scheduleDraft - default values', () => {
    it('should apply default values when applyIfEmpty is true and field is empty', async () => {
      const now = new Date('2025-01-01T10:05:00Z');
      vi.setSystemTime(now);

      const mockDraft = {
        id: 'draft-1',
        userId: 'user-1',
        status: 'draft',
        scheduledAt: null,
        executionVersion: 1,
        files: [{ id: 'file-1' }],
        title: null, // Empty
        uploadMode: 'single',
      };

      const mockAutomation = {
        id: 'auto-1',
        userId: 'user-1',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 60,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: false,
        saleQueuePresetId: null,
        user: { id: 'user-1' },
        scheduleRules: [
          {
            id: 'rule-1',
            type: 'fixed_time',
            timeOfDay: '10:00',
            enabled: true,
            priority: 1,
            daysOfWeek: null,
          },
        ],
        defaultValues: [
          {
            fieldName: 'title',
            value: 'Default Title',
            applyIfEmpty: true,
          },
        ],
        saleQueuePreset: null,
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaDeviationFindMany.mockResolvedValue([mockDraft]);

      const mockTxUpdate = vi.fn().mockResolvedValue({ count: 1 });
      mockPrismaTransaction.mockImplementation(async (callback) => {
        return await callback({
          deviation: {
            updateMany: mockTxUpdate,
          },
        });
      });
      mockScheduleDeviation.mockResolvedValue({});
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});

      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      expect(mockTxUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            title: 'Default Title',
          }),
        })
      );
    });

    it('should not apply default values when applyIfEmpty is true but field has value', async () => {
      const now = new Date('2025-01-01T10:05:00Z');
      vi.setSystemTime(now);

      const mockDraft = {
        id: 'draft-1',
        userId: 'user-1',
        status: 'draft',
        scheduledAt: null,
        executionVersion: 1,
        files: [{ id: 'file-1' }],
        title: 'Existing Title',
        uploadMode: 'single',
      };

      const mockAutomation = {
        id: 'auto-1',
        userId: 'user-1',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 60,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: false,
        saleQueuePresetId: null,
        user: { id: 'user-1' },
        scheduleRules: [
          {
            id: 'rule-1',
            type: 'fixed_time',
            timeOfDay: '10:00',
            enabled: true,
            priority: 1,
            daysOfWeek: null,
          },
        ],
        defaultValues: [
          {
            fieldName: 'title',
            value: 'Default Title',
            applyIfEmpty: true,
          },
        ],
        saleQueuePreset: null,
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaDeviationFindMany.mockResolvedValue([mockDraft]);

      const mockTxUpdate = vi.fn().mockResolvedValue({ count: 1 });
      mockPrismaTransaction.mockImplementation(async (callback) => {
        return await callback({
          deviation: {
            updateMany: mockTxUpdate,
          },
        });
      });
      mockScheduleDeviation.mockResolvedValue({});
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});

      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      // Should not override existing title
      const updateCall = mockTxUpdate.mock.calls[0][0];
      expect(updateCall.data.title).toBeUndefined();
    });

    it('should apply default values when applyIfEmpty is false', async () => {
      const now = new Date('2025-01-01T10:05:00Z');
      vi.setSystemTime(now);

      const mockDraft = {
        id: 'draft-1',
        userId: 'user-1',
        status: 'draft',
        scheduledAt: null,
        executionVersion: 1,
        files: [{ id: 'file-1' }],
        title: 'Existing Title',
        uploadMode: 'single',
      };

      const mockAutomation = {
        id: 'auto-1',
        userId: 'user-1',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 60,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: false,
        saleQueuePresetId: null,
        user: { id: 'user-1' },
        scheduleRules: [
          {
            id: 'rule-1',
            type: 'fixed_time',
            timeOfDay: '10:00',
            enabled: true,
            priority: 1,
            daysOfWeek: null,
          },
        ],
        defaultValues: [
          {
            fieldName: 'title',
            value: 'Force Override',
            applyIfEmpty: false,
          },
        ],
        saleQueuePreset: null,
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaDeviationFindMany.mockResolvedValue([mockDraft]);

      const mockTxUpdate = vi.fn().mockResolvedValue({ count: 1 });
      mockPrismaTransaction.mockImplementation(async (callback) => {
        return await callback({
          deviation: {
            updateMany: mockTxUpdate,
          },
        });
      });
      mockScheduleDeviation.mockResolvedValue({});
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});

      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      expect(mockTxUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            title: 'Force Override',
          }),
        })
      );
    });
  });

  describe('scheduleDraft - sale queue protection', () => {
    it('should apply sale queue protection defaults when enabled', async () => {
      const now = new Date('2025-01-01T10:05:00Z');
      vi.setSystemTime(now);

      const mockDraft = {
        id: 'draft-1',
        userId: 'user-1',
        status: 'draft',
        scheduledAt: null,
        executionVersion: 1,
        files: [{ id: 'file-1' }],
        displayResolution: 0, // Original
        uploadMode: 'single',
      };

      const mockAutomation = {
        id: 'auto-1',
        userId: 'user-1',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 60,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: true,
        saleQueuePresetId: 'preset-1',
        user: { id: 'user-1' },
        scheduleRules: [
          {
            id: 'rule-1',
            type: 'fixed_time',
            timeOfDay: '10:00',
            enabled: true,
            priority: 1,
            daysOfWeek: null,
          },
        ],
        defaultValues: [],
        saleQueuePreset: { id: 'preset-1' },
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaDeviationFindMany.mockResolvedValue([mockDraft]);

      const mockTxUpdate = vi.fn().mockResolvedValue({ count: 1 });
      mockPrismaTransaction.mockImplementation(async (callback) => {
        return await callback({
          deviation: {
            updateMany: mockTxUpdate,
          },
        });
      });
      mockScheduleDeviation.mockResolvedValue({});
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});

      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      expect(mockTxUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            displayResolution: 8, // Force 1920px
            addWatermark: true,
            allowFreeDownload: false,
          }),
        })
      );
    });

    it('should not override displayResolution if already set to non-zero', async () => {
      const now = new Date('2025-01-01T10:05:00Z');
      vi.setSystemTime(now);

      const mockDraft = {
        id: 'draft-1',
        userId: 'user-1',
        status: 'draft',
        scheduledAt: null,
        executionVersion: 1,
        files: [{ id: 'file-1' }],
        displayResolution: 5,
        uploadMode: 'single',
      };

      const mockAutomation = {
        id: 'auto-1',
        userId: 'user-1',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 60,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: true,
        saleQueuePresetId: 'preset-1',
        user: { id: 'user-1' },
        scheduleRules: [
          {
            id: 'rule-1',
            type: 'fixed_time',
            timeOfDay: '10:00',
            enabled: true,
            priority: 1,
            daysOfWeek: null,
          },
        ],
        defaultValues: [],
        saleQueuePreset: { id: 'preset-1' },
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaDeviationFindMany.mockResolvedValue([mockDraft]);

      const mockTxUpdate = vi.fn().mockResolvedValue({ count: 1 });
      mockPrismaTransaction.mockImplementation(async (callback) => {
        return await callback({
          deviation: {
            updateMany: mockTxUpdate,
          },
        });
      });
      mockScheduleDeviation.mockResolvedValue({});
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});

      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      const updateCall = mockTxUpdate.mock.calls[0][0];
      expect(updateCall.data.displayResolution).toBeUndefined();
    });
  });

  describe('scheduleDraft - jitter calculation', () => {
    it('should calculate jitter within min/max range', async () => {
      const now = new Date('2025-01-01T10:05:00Z');
      vi.setSystemTime(now);

      const mockDraft = {
        id: 'draft-1',
        userId: 'user-1',
        status: 'draft',
        scheduledAt: null,
        executionVersion: 1,
        files: [{ id: 'file-1' }],
        uploadMode: 'single',
      };

      const mockAutomation = {
        id: 'auto-1',
        userId: 'user-1',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 60,
        jitterMaxSeconds: 120,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: false,
        saleQueuePresetId: null,
        user: { id: 'user-1' },
        scheduleRules: [
          {
            id: 'rule-1',
            type: 'fixed_time',
            timeOfDay: '10:00',
            enabled: true,
            priority: 1,
            daysOfWeek: null,
          },
        ],
        defaultValues: [],
        saleQueuePreset: null,
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaDeviationFindMany.mockResolvedValue([mockDraft]);

      const mockTxUpdate = vi.fn().mockResolvedValue({ count: 1 });
      mockPrismaTransaction.mockImplementation(async (callback) => {
        return await callback({
          deviation: {
            updateMany: mockTxUpdate,
          },
        });
      });
      mockScheduleDeviation.mockResolvedValue({});
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});

      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      const updateCall = mockTxUpdate.mock.calls[0][0];
      const jitterSeconds = updateCall.data.jitterSeconds;

      expect(jitterSeconds).toBeGreaterThanOrEqual(60);
      expect(jitterSeconds).toBeLessThanOrEqual(120);
    });
  });

  describe('scheduleDraft - transaction atomicity', () => {
    it('should update deviation and queue in transaction', async () => {
      const now = new Date('2025-01-01T10:05:00Z');
      vi.setSystemTime(now);

      const mockDraft = {
        id: 'draft-1',
        userId: 'user-1',
        status: 'draft',
        scheduledAt: null,
        executionVersion: 1,
        files: [{ id: 'file-1' }],
        uploadMode: 'single',
      };

      const mockAutomation = {
        id: 'auto-1',
        userId: 'user-1',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 60,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: false,
        saleQueuePresetId: null,
        user: { id: 'user-1' },
        scheduleRules: [
          {
            id: 'rule-1',
            type: 'fixed_time',
            timeOfDay: '10:00',
            enabled: true,
            priority: 1,
            daysOfWeek: null,
          },
        ],
        defaultValues: [],
        saleQueuePreset: null,
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaDeviationFindMany.mockResolvedValue([mockDraft]);

      const mockTxUpdate = vi.fn().mockResolvedValue({ count: 1 });
      mockPrismaTransaction.mockImplementation(async (callback) => {
        return await callback({
          deviation: {
            updateMany: mockTxUpdate,
          },
        });
      });
      mockScheduleDeviation.mockResolvedValue({});
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});

      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      expect(mockPrismaTransaction).toHaveBeenCalled();
      expect(mockTxUpdate).toHaveBeenCalled();
      expect(mockScheduleDeviation).toHaveBeenCalledWith(
        'draft-1',
        'user-1',
        expect.any(Date),
        'single'
      );
    });

    it('should handle scheduling errors', async () => {
      const now = new Date('2025-01-01T10:05:00Z');
      vi.setSystemTime(now);

      const mockDraft = {
        id: 'draft-1',
        userId: 'user-1',
        status: 'draft',
        scheduledAt: null,
        executionVersion: 1,
        files: [{ id: 'file-1' }],
        uploadMode: 'single',
      };

      const mockAutomation = {
        id: 'auto-1',
        userId: 'user-1',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 60,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: false,
        saleQueuePresetId: null,
        user: { id: 'user-1' },
        scheduleRules: [
          {
            id: 'rule-1',
            type: 'fixed_time',
            timeOfDay: '10:00',
            enabled: true,
            priority: 1,
            daysOfWeek: null,
          },
        ],
        defaultValues: [],
        saleQueuePreset: null,
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaDeviationFindMany.mockResolvedValue([mockDraft]);
      mockPrismaTransaction.mockImplementation(async (callback) => {
        return await callback({
          deviation: {
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
        });
      });
      mockScheduleDeviation.mockRejectedValue(new Error('Queue error'));
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});

      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to queue draft draft-1'),
        expect.any(Error)
      );
      // Past-due recovery will publish it, so it counts toward the run and the daily quota.
      expect(mockPrismaAutomationExecutionLogUpdate).toHaveBeenCalledWith({
        where: { id: 'log-1' },
        data: { scheduledCount: { increment: 1 } },
      });
    });
  });

  describe('claiming drafts', () => {
    const mockDraft = (id: string) => ({
      id,
      userId: 'user-1',
      status: 'draft',
      scheduledAt: null,
      executionVersion: 1,
      files: [{ id: `file-${id}` }],
      uploadMode: 'single',
    });

    const automation = {
      id: 'auto-1',
      userId: 'user-1',
      kind: 'publishing',
      enabled: true,
      draftSelectionMethod: 'fifo',
      jitterMinSeconds: 0,
      jitterMaxSeconds: 60,
      stashOnlyByDefault: false,
      autoAddToSaleQueue: false,
      saleQueuePresetId: null,
      subscriptionTierId: null,
      subscriptionTierName: 'Tall',
      subscriptionDryRun: true,
      user: { id: 'user-1' },
      scheduleRules: [
        {
          id: 'rule-1',
          type: 'fixed_time',
          timeOfDay: '10:00',
          deviationsPerInterval: 2,
          enabled: true,
          priority: 1,
          daysOfWeek: null,
        },
      ],
      defaultValues: [],
      saleQueuePreset: null,
    };

    const run = async (automationToRun: object) => {
      vi.setSystemTime(new Date('2025-01-01T10:05:00Z'));
      mockPrismaAutomationFindMany.mockResolvedValue([automationToRun]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});
      mockPrismaTransaction.mockImplementation(async (callback: any) =>
        callback({
          deviation: {
            updateMany: mockPrismaDeviationUpdateMany,
            update: mockPrismaDeviationUpdateMany,
          },
          subscriptionQueue: { create: mockPrismaSubscriptionQueueCreate },
        })
      );
      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();
    };

    beforeEach(() => {
      mockPrismaDeviationFindMany.mockReset();
      mockPrismaDeviationUpdateMany.mockReset().mockResolvedValue({ count: 1 });
      mockPrismaSubscriptionQueueCreate.mockReset().mockResolvedValue({});
      mockScheduleDeviation.mockReset().mockResolvedValue(undefined);
    });

    it('never dates a draft without also scheduling it, even when scheduling fails', async () => {
      mockPrismaDeviationFindMany.mockResolvedValue([mockDraft('draft-1')]);
      mockScheduleDeviation.mockRejectedValue(new Error('Queue error'));

      await run(automation);

      expect(mockPrismaDeviationUpdateMany).toHaveBeenCalled();
      for (const [{ data }] of mockPrismaDeviationUpdateMany.mock.calls) {
        expect(data).toMatchObject({ status: 'scheduled', scheduledAt: expect.any(Date) });
      }
    });

    it('claims only the draft it selected', async () => {
      mockPrismaDeviationFindMany.mockResolvedValue([mockDraft('draft-1')]);

      await run(automation);

      expect(mockPrismaDeviationUpdateMany.mock.calls[0][0].where).toEqual({
        id: 'draft-1',
        status: 'draft',
        scheduledAt: null,
        stashItemId: null,
        executionLockId: null,
        executionVersion: 1,
        files: { none: { publishState: { in: ['started', 'unknown'] } } },
      });
    });

    it('takes the next candidate when one is lost to someone else', async () => {
      mockPrismaDeviationFindMany.mockResolvedValueOnce(
        ['draft-1', 'draft-2', 'draft-3', 'draft-4'].map(mockDraft)
      );
      mockPrismaDeviationUpdateMany.mockResolvedValueOnce({ count: 0 });

      await run(automation);

      expect(mockScheduleDeviation.mock.calls.map(([id]) => id)).toEqual(['draft-2', 'draft-3']);
    });

    it('stops after the requested number of errors instead of trying every draft', async () => {
      mockPrismaDeviationFindMany.mockResolvedValue(
        ['draft-1', 'draft-2', 'draft-3', 'draft-4'].map(mockDraft)
      );
      mockPrismaDeviationUpdateMany.mockRejectedValue(new Error('Database error'));

      await run(automation);

      expect(mockPrismaDeviationUpdateMany).toHaveBeenCalledTimes(2);
      expect(mockScheduleDeviation).not.toHaveBeenCalled();
    });

    it('creates no subscription job for a draft lost to someone else', async () => {
      mockPrismaDeviationFindMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([mockDraft('draft-1')])
        .mockResolvedValueOnce([]);
      mockPrismaDeviationUpdateMany.mockResolvedValue({ count: 0 });

      await run({ ...automation, kind: 'subscription' });

      expect(mockPrismaSubscriptionQueueCreate).not.toHaveBeenCalled();
      expect(mockScheduleDeviation).not.toHaveBeenCalled();
    });
  });

  describe('logExecution', () => {
    it('should log execution with all parameters', async () => {
      const now = new Date('2025-01-01T10:05:00Z');
      vi.setSystemTime(now);

      const mockDraft = {
        id: 'draft-1',
        userId: 'user-1',
        status: 'draft',
        scheduledAt: null,
        executionVersion: 1,
        files: [{ id: 'file-1' }],
        uploadMode: 'single',
      };

      const mockAutomation = {
        id: 'auto-1',
        userId: 'user-1',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 60,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: false,
        saleQueuePresetId: null,
        user: { id: 'user-1' },
        scheduleRules: [
          {
            id: 'rule-1',
            type: 'fixed_time',
            timeOfDay: '10:00',
            enabled: true,
            priority: 1,
            daysOfWeek: null,
          },
        ],
        defaultValues: [],
        saleQueuePreset: null,
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaDeviationFindMany.mockResolvedValue([mockDraft]);
      mockPrismaTransaction.mockImplementation(async (callback) => {
        return await callback({
          deviation: {
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
        });
      });
      mockScheduleDeviation.mockResolvedValue({});
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});

      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      expect(mockPrismaAutomationExecutionLogCreate).toHaveBeenCalledWith({
        data: {
          automationId: 'auto-1',
          ruleId: 'rule-1',
          triggeredByRuleType: 'fixed_time',
          scheduledCount: 0,
          errorMessage: 'This run was interrupted before it finished.',
        },
      });
      expect(mockPrismaAutomationExecutionLogUpdate.mock.calls.map(([call]) => call)).toEqual([
        { where: { id: 'log-1' }, data: { scheduledCount: { increment: 1 } } },
        { where: { id: 'log-1' }, data: { errorMessage: null } },
      ]);
    });
  });

  describe('isEmpty helper', () => {
    it('should treat null as empty', async () => {
      const now = new Date('2025-01-01T10:05:00Z');
      vi.setSystemTime(now);

      const mockDraft = {
        id: 'draft-1',
        userId: 'user-1',
        status: 'draft',
        scheduledAt: null,
        executionVersion: 1,
        files: [{ id: 'file-1' }],
        title: null,
        uploadMode: 'single',
      };

      const mockAutomation = {
        id: 'auto-1',
        userId: 'user-1',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 60,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: false,
        saleQueuePresetId: null,
        user: { id: 'user-1' },
        scheduleRules: [
          {
            id: 'rule-1',
            type: 'fixed_time',
            timeOfDay: '10:00',
            enabled: true,
            priority: 1,
            daysOfWeek: null,
          },
        ],
        defaultValues: [
          {
            fieldName: 'title',
            value: 'Default',
            applyIfEmpty: true,
          },
        ],
        saleQueuePreset: null,
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaDeviationFindMany.mockResolvedValue([mockDraft]);

      const mockTxUpdate = vi.fn().mockResolvedValue({ count: 1 });
      mockPrismaTransaction.mockImplementation(async (callback) => {
        return await callback({
          deviation: {
            updateMany: mockTxUpdate,
          },
        });
      });
      mockScheduleDeviation.mockResolvedValue({});
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});

      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      expect(mockTxUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            title: 'Default',
          }),
        })
      );
    });

    it('should treat false as empty', async () => {
      const now = new Date('2025-01-01T10:05:00Z');
      vi.setSystemTime(now);

      const mockDraft = {
        id: 'draft-1',
        userId: 'user-1',
        status: 'draft',
        scheduledAt: null,
        executionVersion: 1,
        files: [{ id: 'file-1' }],
        isMature: false,
        uploadMode: 'single',
      };

      const mockAutomation = {
        id: 'auto-1',
        userId: 'user-1',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 60,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: false,
        saleQueuePresetId: null,
        user: { id: 'user-1' },
        scheduleRules: [
          {
            id: 'rule-1',
            type: 'fixed_time',
            timeOfDay: '10:00',
            enabled: true,
            priority: 1,
            daysOfWeek: null,
          },
        ],
        defaultValues: [
          {
            fieldName: 'isMature',
            value: true,
            applyIfEmpty: true,
          },
        ],
        saleQueuePreset: null,
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaDeviationFindMany.mockResolvedValue([mockDraft]);

      const mockTxUpdate = vi.fn().mockResolvedValue({ count: 1 });
      mockPrismaTransaction.mockImplementation(async (callback) => {
        return await callback({
          deviation: {
            updateMany: mockTxUpdate,
          },
        });
      });
      mockScheduleDeviation.mockResolvedValue({});
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});

      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      expect(mockTxUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            isMature: true,
          }),
        })
      );
    });

    it('should treat 0 as empty', async () => {
      const now = new Date('2025-01-01T10:05:00Z');
      vi.setSystemTime(now);

      const mockDraft = {
        id: 'draft-1',
        userId: 'user-1',
        status: 'draft',
        scheduledAt: null,
        executionVersion: 1,
        files: [{ id: 'file-1' }],
        displayResolution: 0,
        uploadMode: 'single',
      };

      const mockAutomation = {
        id: 'auto-1',
        userId: 'user-1',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 60,
        stashOnlyByDefault: false,
        autoAddToSaleQueue: false,
        saleQueuePresetId: null,
        user: { id: 'user-1' },
        scheduleRules: [
          {
            id: 'rule-1',
            type: 'fixed_time',
            timeOfDay: '10:00',
            enabled: true,
            priority: 1,
            daysOfWeek: null,
          },
        ],
        defaultValues: [
          {
            fieldName: 'displayResolution',
            value: 5,
            applyIfEmpty: true,
          },
        ],
        saleQueuePreset: null,
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaDeviationFindMany.mockResolvedValue([mockDraft]);

      const mockTxUpdate = vi.fn().mockResolvedValue({ count: 1 });
      mockPrismaTransaction.mockImplementation(async (callback) => {
        return await callback({
          deviation: {
            updateMany: mockTxUpdate,
          },
        });
      });
      mockScheduleDeviation.mockResolvedValue({});
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});

      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      expect(mockTxUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            displayResolution: 5,
          }),
        })
      );
    });
  });

  describe('stashOnly default', () => {
    it('should apply stashOnly default when draft has null value', async () => {
      const now = new Date('2025-01-01T10:05:00Z');
      vi.setSystemTime(now);

      const mockDraft = {
        id: 'draft-1',
        userId: 'user-1',
        status: 'draft',
        scheduledAt: null,
        executionVersion: 1,
        files: [{ id: 'file-1' }],
        stashOnly: null,
        uploadMode: 'single',
      };

      const mockAutomation = {
        id: 'auto-1',
        userId: 'user-1',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 60,
        stashOnlyByDefault: true,
        autoAddToSaleQueue: false,
        saleQueuePresetId: null,
        user: { id: 'user-1' },
        scheduleRules: [
          {
            id: 'rule-1',
            type: 'fixed_time',
            timeOfDay: '10:00',
            enabled: true,
            priority: 1,
            daysOfWeek: null,
          },
        ],
        defaultValues: [],
        saleQueuePreset: null,
      };

      mockPrismaAutomationFindMany.mockResolvedValue([mockAutomation]);
      mockPrismaAutomationUpdateMany.mockResolvedValue({ count: 1 });
      mockPrismaDeviationFindMany.mockResolvedValue([mockDraft]);

      const mockTxUpdate = vi.fn().mockResolvedValue({ count: 1 });
      mockPrismaTransaction.mockImplementation(async (callback) => {
        return await callback({
          deviation: {
            updateMany: mockTxUpdate,
          },
        });
      });
      mockScheduleDeviation.mockResolvedValue({});
      mockPrismaAutomationExecutionLogCreate.mockResolvedValue({});

      const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
      await runAutoSchedulerManually();

      expect(mockTxUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            stashOnly: true,
          }),
        })
      );
    });
  });
});
