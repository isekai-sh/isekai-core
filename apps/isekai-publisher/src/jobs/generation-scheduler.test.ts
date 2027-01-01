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
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { queueGenerationRun } = vi.hoisted(() => ({ queueGenerationRun: vi.fn() }));

vi.mock('../db/index.js', () => ({
  prisma: {
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
    comfyConnection: { findMany: vi.fn().mockResolvedValue([]), updateMany: vi.fn() },
    generationRecipe: { findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    generationWorkflow: { createMany: vi.fn() },
    generationRun: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
      createMany: vi.fn(),
      count: vi.fn(),
    },
    deviation: { count: vi.fn() },
  },
}));
vi.mock('../queues/generation.js', () => ({ queueGenerationRun }));

import { prisma } from '../db/index.js';
import {
  calculateInventoryRequest,
  countIsekaiUploadNodes,
  findPromptInComfyQueue,
  isInventoryCheckDue,
  isScheduledNow,
  readComfyHistoryOutcome,
  reconcileSubmittedRuns,
  runGenerationScheduler,
} from './generation-scheduler.js';

const submittedRun = {
  id: 'run-1',
  recipeId: 'recipe-1',
  attempt: 1,
  comfyPromptId: 'run-1',
  submittedAt: new Date('2026-09-06T09:00:00.000Z'),
  storedWorkflow: { workflow: { upload: { class_type: 'IsekaiUpload', inputs: {} } } },
  recipe: { timeoutMinutes: 180, connection: { baseUrl: 'http://gpu.local:8188' } },
};

describe('ComfyUI restart recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.generationRun.updateMany).mockResolvedValue({ count: 1 } as never);
    vi.mocked(prisma.comfyConnection.updateMany).mockResolvedValue({ count: 1 } as never);
    vi.mocked(prisma.$transaction).mockImplementation(((callback: any) =>
      callback(prisma)) as never);
    vi.mocked(prisma.generationRecipe.update).mockResolvedValue({
      consecutiveFailures: 1,
      triggerMode: 'inventory',
      pausedAt: null,
    } as never);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('requeues an idempotent single-upload prompt missing from queue and history', async () => {
    vi.mocked(prisma.generationRun.findMany).mockResolvedValue([submittedRun] as never);
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 200 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ queue_running: [], queue_pending: [] }), { status: 200 })
        )
    );

    await reconcileSubmittedRuns(new Date('2026-09-06T09:01:00.000Z'));

    expect(prisma.generationRun.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'run-1', status: 'submitted', comfyPromptId: 'run-1' },
        data: expect.objectContaining({
          status: 'queued',
          attempt: { increment: 1 },
          comfyPromptId: null,
          submittedAt: null,
        }),
      })
    );
    expect(queueGenerationRun).toHaveBeenCalledWith('run-1');
  });

  it('fails an orphaned multi-upload prompt instead of risking duplicate uploads', async () => {
    vi.mocked(prisma.generationRun.findMany).mockResolvedValue([
      {
        ...submittedRun,
        storedWorkflow: {
          workflow: {
            first: { class_type: 'IsekaiUpload', inputs: {} },
            second: { class_type: 'IsekaiUpload', inputs: {} },
          },
        },
      },
    ] as never);
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 200 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ queue_running: [], queue_pending: [] }), { status: 200 })
        )
    );

    await reconcileSubmittedRuns(new Date('2026-09-06T09:01:00.000Z'));

    expect(prisma.generationRun.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'failed',
          errorMessage: expect.stringContaining('retry manually'),
        }),
      })
    );
    expect(queueGenerationRun).not.toHaveBeenCalled();
  });

  it('ends an overdue run of an offline server without counting a failure', async () => {
    vi.mocked(prisma.generationRun.findMany).mockResolvedValue([submittedRun] as never);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));

    await reconcileSubmittedRuns(new Date('2026-09-06T12:00:00.000Z'));

    expect(prisma.generationRun.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'timed_out' }) })
    );
    expect(prisma.generationRecipe.update).not.toHaveBeenCalled();
  });
});

describe('scheduled runs', () => {
  it('stores the workflow once and points every run at it', async () => {
    vi.clearAllMocks();
    vi.mocked(prisma.$transaction).mockImplementation(((callback: any) =>
      callback(prisma)) as never);
    vi.mocked(prisma.generationRecipe.updateMany).mockResolvedValue({ count: 1 } as never);
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ paused_at: null }]);
    vi.mocked(prisma.generationRun.count).mockResolvedValue(0);
    vi.mocked(prisma.deviation.count).mockResolvedValue(0);
    const workflow = { upload: { class_type: 'IsekaiUpload', inputs: {} } };
    vi.mocked(prisma.generationRecipe.findMany).mockResolvedValue([
      {
        id: 'recipe-1',
        userId: 'user-1',
        name: 'Refill',
        triggerMode: 'inventory',
        cooldownMinutes: 1,
        lastEvaluationLock: null,
        lowWatermark: 5,
        targetStock: 3,
        workflow,
        workflowHash: 'hash-1',
        workflowVersion: 2,
        outputPolicy: 'direct_to_draft',
        user: { timezone: 'UTC' },
      },
    ] as never);

    await runGenerationScheduler(new Date('2026-09-06T09:01:00.000Z'));

    expect(prisma.generationWorkflow.createMany).toHaveBeenCalledWith({
      data: [{ userId: 'user-1', workflowHash: 'hash-1', workflow }],
      skipDuplicates: true,
    });
    const runs = vi.mocked(prisma.generationRun.createMany).mock.calls[0][0]!.data as object[];
    expect(runs).toHaveLength(3);
    for (const run of runs) {
      expect(run).toMatchObject({ userId: 'user-1', workflowHash: 'hash-1' });
      expect(run).not.toHaveProperty('workflow');
    }
  });

  it('leaves out paused generators and offline servers', async () => {
    vi.mocked(prisma.generationRecipe.findMany).mockResolvedValue([]);
    await runGenerationScheduler();
    expect(prisma.generationRecipe.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          pausedAt: null,
          connection: { enabled: true, unreachableSince: null },
        }),
      })
    );
  });
});

describe('ComfyUI restart recovery helpers', () => {
  it('finds prompt IDs in both running and pending queues', () => {
    expect(
      findPromptInComfyQueue(
        { queue_running: [[1, 'running-id']], queue_pending: [[2, 'pending-id']] },
        'running-id'
      )
    ).toBe(true);
    expect(
      findPromptInComfyQueue(
        { queue_running: [[1, 'running-id']], queue_pending: [[2, 'pending-id']] },
        'pending-id'
      )
    ).toBe(true);
    expect(
      findPromptInComfyQueue(
        { queue_running: [[1, 'running-id']], queue_pending: [[2, 'pending-id']] },
        'missing-id'
      )
    ).toBe(false);
  });

  it('does not treat malformed queue responses as an absent prompt', () => {
    expect(findPromptInComfyQueue({}, 'prompt-id')).toBeNull();
    expect(findPromptInComfyQueue(null, 'prompt-id')).toBeNull();
  });

  it('counts upload nodes so only single-upload workflows are retried automatically', () => {
    expect(countIsekaiUploadNodes({ one: { class_type: 'IsekaiUpload', inputs: {} } })).toBe(1);
    expect(
      countIsekaiUploadNodes({
        one: { class_type: 'IsekaiUpload', inputs: {} },
        two: { class_type: 'IsekaiUpload', inputs: {} },
        sampler: { class_type: 'KSampler', inputs: {} },
      })
    ).toBe(2);
    expect(countIsekaiUploadNodes(null)).toBe(0);
  });
});

describe('calculateInventoryRequest', () => {
  it('requests the configured quantity when drafts are below the threshold', () => {
    expect(calculateInventoryRequest(39, 0, 100, 100)).toBe(100);
  });

  it('does not trigger at or above the draft threshold', () => {
    expect(calculateInventoryRequest(100, 0, 100, 100)).toBe(0);
    expect(calculateInventoryRequest(101, 0, 100, 100)).toBe(0);
  });

  it('leaves an active generator run alone', () => {
    expect(calculateInventoryRequest(39, 1, 100, 100)).toBe(0);
  });
});

describe('isInventoryCheckDue', () => {
  it('evaluates immediately, then waits for the configured interval', () => {
    const now = new Date('2026-09-04T10:10:00.000Z');
    expect(isInventoryCheckDue(5, now, null)).toBe(true);
    expect(isInventoryCheckDue(5, now, new Date('2026-09-04T10:06:00.000Z'))).toBe(false);
    expect(isInventoryCheckDue(5, now, new Date('2026-09-04T10:05:00.000Z'))).toBe(true);
  });
});

describe('isScheduledNow', () => {
  it('matches the configured local time and runs only once per local day', () => {
    const now = new Date('2026-09-04T02:01:00.000Z'); // 09:01 Asia/Jakarta, Friday
    expect(isScheduledNow('09:00', ['friday'], 'Asia/Jakarta', now, null)).toBe(true);
    expect(
      isScheduledNow('09:00', ['friday'], 'Asia/Jakarta', now, new Date('2026-09-04T01:00:00.000Z'))
    ).toBe(false);
  });

  it('does not match a different configured day', () => {
    expect(
      isScheduledNow(
        '09:00',
        ['monday'],
        'Asia/Jakarta',
        new Date('2026-09-04T02:01:00.000Z'),
        null
      )
    ).toBe(false);
  });
});

describe('readComfyHistoryOutcome', () => {
  it('recognizes a completed multi-output workflow', () => {
    expect(
      readComfyHistoryOutcome(
        {
          'prompt-1': {
            status: { status_str: 'success', completed: true, messages: [] },
          },
        },
        'prompt-1'
      )
    ).toEqual({ status: 'completed' });
  });

  it('returns the ComfyUI execution error', () => {
    expect(
      readComfyHistoryOutcome(
        {
          'prompt-1': {
            status: {
              status_str: 'error',
              completed: false,
              messages: [
                ['execution_error', { exception_message: 'Upload failed for the second account' }],
              ],
            },
          },
        },
        'prompt-1'
      )
    ).toEqual({ status: 'failed', errorMessage: 'Upload failed for the second account' });
  });

  it('keeps waiting while ComfyUI has no history entry', () => {
    expect(readComfyHistoryOutcome({}, 'prompt-1')).toBeNull();
  });
});
