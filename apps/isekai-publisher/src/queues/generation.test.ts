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

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

process.env.REDIS_URL = 'redis://localhost:6379';

vi.mock('bullmq', () => ({
  DelayedError: class MockDelayedError extends Error {},
  Queue: class MockQueue {
    on = vi.fn();
    getJob = vi.fn().mockResolvedValue(null);
    add = vi.fn();
  },
  Worker: class MockWorker {
    on = vi.fn();
  },
}));

vi.mock('ioredis', () => ({
  Redis: class {
    on() {}
  },
}));
vi.mock('../db/index.js', () => ({
  prisma: {
    generationRun: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    comfyConnection: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    $transaction: vi.fn(),
  },
}));

import { prisma } from '../db/index.js';

let dispatchRun: typeof import('./generation.js').dispatchRun;
let injectGenerationContext: typeof import('./generation.js').injectGenerationContext;
let isComfyQueueBusy: typeof import('./generation.js').isComfyQueueBusy;

beforeAll(async () => {
  ({ dispatchRun, injectGenerationContext, isComfyQueueBusy } = await import('./generation.js'));
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('injectGenerationContext', () => {
  it('derives stable but different numeric seeds for every generation run', () => {
    const workflow = {
      sampler: { class_type: 'KSampler', inputs: { seed: 123, cfg: 7 } },
      randomizer: { class_type: 'IsekaiDynamicString', inputs: { seed: 456 } },
      linked: { class_type: 'Example', inputs: { seed: ['seed-source', 0] } },
      upload: { class_type: 'IsekaiUpload', inputs: {} },
    };

    const first = injectGenerationContext(workflow, 'run-1', 'run-1:0', 'direct_to_draft');
    const firstRetry = injectGenerationContext(workflow, 'run-1', 'run-1:0', 'direct_to_draft');
    const second = injectGenerationContext(workflow, 'run-2', 'run-2:0', 'direct_to_draft');

    expect(first.sampler.inputs.seed).toBe(firstRetry.sampler.inputs.seed);
    expect(first.sampler.inputs.seed).not.toBe(second.sampler.inputs.seed);
    expect(first.randomizer.inputs.seed).not.toBe(second.randomizer.inputs.seed);
    expect(first.linked.inputs.seed).toEqual(['seed-source', 0]);
    expect(workflow.sampler.inputs.seed).toBe(123);
  });

  it('injects correlation and the centrally configured output policy', () => {
    const workflow = {
      '1': { class_type: 'IsekaiUpload', inputs: { title: 'Artwork', api_key: '' } },
    };

    const result = injectGenerationContext(workflow, 'run-1', 'run-1:0', 'direct_to_draft');

    expect(result['1'].inputs).toMatchObject({
      generation_run_id: 'run-1',
      generation_output_key: 'run-1:0',
      submission_policy: 'Direct to draft',
    });
    expect(workflow['1'].inputs).not.toHaveProperty('generation_run_id');
  });

  it('applies policy to every upload without cross-account run correlation', () => {
    const result = injectGenerationContext(
      {
        '1': { class_type: 'IsekaiUpload', inputs: { api_key: 'account-one' } },
        '2': { class_type: 'IsekaiUpload', inputs: { api_key: 'account-two' } },
      },
      'run-1',
      'run-1:0',
      'manual_review'
    );

    expect(result['1'].inputs).toMatchObject({
      api_key: 'account-one',
      submission_policy: 'Manual review',
      generation_run_id: '',
      generation_output_key: '',
    });
    expect(result['2'].inputs).toMatchObject({
      api_key: 'account-two',
      submission_policy: 'Manual review',
      generation_run_id: '',
      generation_output_key: '',
    });
  });

  it('preserves an explicit per-upload QA decision gate', () => {
    const result = injectGenerationContext(
      {
        qa: {
          class_type: 'IsekaiUpload',
          inputs: {
            submission_policy: 'Use QA decision',
            qa_approved: ['visual-qa', 1],
          },
        },
        defaulted: {
          class_type: 'IsekaiUpload',
          inputs: { submission_policy: 'Manual review' },
        },
      },
      'run-1',
      'run-1:0',
      'direct_to_draft'
    );

    expect(result.qa.inputs.submission_policy).toBe('Use QA decision');
    expect(result.defaulted.inputs.submission_policy).toBe('Direct to draft');
  });
});

describe('ComfyUI server pool', () => {
  const run = {
    id: 'run-1',
    userId: 'user-1',
    recipeId: 'recipe-1',
    status: 'queued',
    attempt: 1,
    outputKey: 'run-1:0',
    outputPolicy: 'direct_to_draft' as const,
    storedWorkflow: { workflow: { upload: { class_type: 'IsekaiUpload', inputs: {} } } },
    recipe: {
      connection: {
        enabled: true,
        baseUrl: 'http://gpu.local:8188',
      },
    },
  };

  function mockTransaction(options: {
    submitted?: { id: string } | null;
    oldest?: { id: string } | null;
  }) {
    const submitted = Object.hasOwn(options, 'submitted') ? options.submitted : null;
    const oldest = Object.hasOwn(options, 'oldest') ? options.oldest : { id: run.id };
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ lock_acquired: '' }]),
      generationRun: {
        findUnique: vi.fn().mockResolvedValue({ status: 'queued', attempt: 1 }),
        findFirst: vi.fn().mockResolvedValueOnce(submitted).mockResolvedValueOnce(oldest),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    vi.mocked(prisma.$transaction).mockImplementation(async (callback: any) => callback(tx) as any);
    return tx;
  }

  function mockJob() {
    return {
      data: { runId: run.id },
      token: 'worker-token',
      moveToDelayed: vi.fn().mockResolvedValue(undefined),
    } as any;
  }

  it('keeps a run queued while another account owns the same ComfyUI URL', async () => {
    vi.mocked(prisma.generationRun.findUnique).mockResolvedValue(run as any);
    const tx = mockTransaction({ submitted: { id: 'other-account-run' } });
    const job = mockJob();

    await expect(dispatchRun(job)).rejects.toThrow('Waiting for ComfyUI pool');

    expect(tx.generationRun.findFirst).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: {
          status: 'submitted',
          recipe: { connection: { baseUrl: 'http://gpu.local:8188' } },
        },
      })
    );
    expect(job.moveToDelayed).toHaveBeenCalledWith(expect.any(Number), 'worker-token');
    expect(prisma.generationRun.updateMany).not.toHaveBeenCalled();
  });

  it('dispatches only the oldest queued run when the server is idle', async () => {
    vi.mocked(prisma.generationRun.findUnique).mockResolvedValue(run as any);
    const tx = mockTransaction({ submitted: null, oldest: { id: run.id } });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({}) })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ queue_running: [], queue_pending: [] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        text: async () => JSON.stringify({ prompt_id: run.id }),
      });
    vi.stubGlobal('fetch', fetchMock);

    await expect(dispatchRun(mockJob())).resolves.toEqual({
      kind: 'dispatched',
      promptId: run.id,
    });

    expect(fetchMock).toHaveBeenLastCalledWith(
      'http://gpu.local:8188/prompt',
      // To another address it would take the workflow with its keys along
      expect.objectContaining({ method: 'POST', redirect: 'manual' })
    );
    expect(tx.generationRun.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'submitted' }) })
    );
  });

  it('submits a retry under its own prompt id', async () => {
    vi.mocked(prisma.generationRun.findUnique).mockResolvedValue({ ...run, attempt: 2 } as any);
    const tx = mockTransaction({});
    tx.generationRun.findUnique.mockResolvedValue({ status: 'queued', attempt: 2 });
    const prompts: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: { body?: string }) => {
        if (url.endsWith('/queue')) {
          return Response.json({ queue_running: [], queue_pending: [] });
        }
        if (init?.body) {
          prompts.push(JSON.parse(init.body).prompt_id);
          return Response.json({ prompt_id: prompts[0] });
        }
        // The first try failed, and ComfyUI still remembers it
        const error = { status: { status_str: 'error', messages: [] } };
        return Response.json(url.endsWith('/run-1') ? { 'run-1': error } : {});
      })
    );

    await expect(dispatchRun(mockJob())).resolves.toMatchObject({ kind: 'dispatched' });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).not.toBe('run-1');
  });

  it('leaves a run queued when the database fails', async () => {
    vi.mocked(prisma.generationRun.findUnique).mockResolvedValue(run as any);
    const error = Object.assign(new Error('Transaction timed out'), {
      name: 'PrismaClientKnownRequestError',
    });
    vi.mocked(prisma.$transaction).mockRejectedValue(error);

    await expect(dispatchRun(mockJob())).rejects.toBe(error);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('does not bypass an older queued run from another account', async () => {
    vi.mocked(prisma.generationRun.findUnique).mockResolvedValue(run as any);
    mockTransaction({ submitted: null, oldest: { id: 'older-run' } });
    const job = mockJob();

    await expect(dispatchRun(job)).rejects.toThrow('Waiting for ComfyUI pool');
    expect(job.moveToDelayed).toHaveBeenCalled();
  });

  it('stays queued when ComfyUI already has work from outside Core', async () => {
    vi.mocked(prisma.generationRun.findUnique).mockResolvedValue(run as any);
    mockTransaction({ submitted: null, oldest: { id: run.id } });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({}) })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ queue_running: [['external']], queue_pending: [] }),
      });
    vi.stubGlobal('fetch', fetchMock);
    const job = mockJob();

    await expect(dispatchRun(job)).rejects.toThrow('ComfyUI is busy');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).not.toHaveBeenCalledWith('http://gpu.local:8188/prompt', expect.anything());
    expect(prisma.generationRun.updateMany).not.toHaveBeenCalled();
  });

  it('recognizes both running and pending ComfyUI work as busy', () => {
    expect(isComfyQueueBusy({ queue_running: [['run']], queue_pending: [] })).toBe(true);
    expect(isComfyQueueBusy({ queue_running: [], queue_pending: [['pending']] })).toBe(true);
    expect(isComfyQueueBusy({ queue_running: [], queue_pending: [] })).toBe(false);
    expect(isComfyQueueBusy({ unexpected: true })).toBe(true);
    expect(isComfyQueueBusy(null)).toBe(true);
  });
});
