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
import { createMockRequest, createMockResponse } from '../test-helpers/express-mock.js';

const { queueGenerationRunNonFatal } = vi.hoisted(() => ({
  queueGenerationRunNonFatal: vi.fn(),
}));

vi.mock('../queues/generation.js', () => ({ queueGenerationRunNonFatal }));
vi.mock('../lib/env.js', () => ({ env: { COMFYUI_ALLOW_DIRECT_TO_DRAFT: false } }));
vi.mock('../db/index.js', () => ({
  prisma: {
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
    comfyConnection: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      delete: vi.fn(),
    },
    generationRecipe: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      count: vi.fn(),
    },
    generationWorkflow: { createMany: vi.fn() },
    generationRun: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      createMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      count: vi.fn(),
    },
    deviation: { count: vi.fn() },
  },
}));

import { prisma } from '../db/index.js';
import { generationRouter } from './generation.js';

async function callRoute(method: string, path: string, request: unknown, response: unknown) {
  const route = (generationRouter as any).stack.find(
    (item: any) => item.route?.path === path && item.route?.methods?.[method.toLowerCase()]
  );
  if (!route) throw new Error(`Route ${method} ${path} not found`);
  await route.route.stack[0].handle(request, response);
}

const workflow = {
  '1': { class_type: 'KSampler', inputs: { seed: 1 } },
  '2': { class_type: 'IsekaiUpload', inputs: { image: ['1', 0], title: 'Artwork', api_key: '' } },
};

const baseRecipeInput = {
  name: 'Draft refill',
  description: 'Keeps drafts stocked',
  connectionId: '11111111-1111-4111-8111-111111111111',
  enabled: false,
  workflow,
  triggerMode: 'manual',
  outputPolicy: 'manual_review',
  lowWatermark: 5,
  targetStock: 10,
  scheduledQuantity: 1,
  scheduleTime: null,
  daysOfWeek: ['monday'],
  maxPerRun: 5,
  maxPerDay: 20,
  cooldownMinutes: 30,
  timeoutMinutes: 180,
};

describe('generation routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (prisma.$transaction as any).mockImplementation((callback: any) => callback(prisma));
    (prisma.$queryRaw as any).mockResolvedValue([{ id: 'recipe-1' }]);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('normalizes and saves a ComfyUI connection', async () => {
    const now = new Date();
    (prisma.comfyConnection.create as any).mockImplementation(({ data }: any) => ({
      id: 'connection-1',
      ...data,
      createdAt: now,
      updatedAt: now,
    }));
    const request = createMockRequest({
      user: { id: 'user-1' } as any,
      body: { name: 'GPU', baseUrl: 'http://10.0.0.5:8188/', enabled: true },
    });
    const response = createMockResponse();

    await callRoute('POST', '/connections', request, response);

    expect(prisma.comfyConnection.create).toHaveBeenCalledWith({
      data: {
        name: 'GPU',
        baseUrl: 'http://10.0.0.5:8188',
        enabled: true,
        userId: 'user-1',
      },
    });
    expect(response.status).toHaveBeenCalledWith(201);
  });

  it('rejects changing a ComfyUI URL while the connection has active runs', async () => {
    (prisma.comfyConnection.findFirst as any).mockResolvedValue({
      id: 'connection-1',
      userId: 'user-1',
      name: 'GPU',
      baseUrl: 'http://10.0.0.5:8188',
      enabled: true,
    });
    (prisma.generationRun.findFirst as any).mockResolvedValue({ id: 'active-run' });
    const request = createMockRequest({
      user: { id: 'user-1' } as any,
      params: { id: 'connection-1' },
      body: { name: 'GPU', baseUrl: 'http://10.0.0.6:8188', enabled: true },
    });
    const response = createMockResponse();

    await expect(callRoute('PUT', '/connections/:id', request, response)).rejects.toMatchObject({
      statusCode: 409,
      message: 'Wait for queued and submitted runs to finish before changing the ComfyUI URL',
    });
    expect(prisma.comfyConnection.update).not.toHaveBeenCalled();
  });

  it('returns a sanitized live report for an owned ComfyUI connection', async () => {
    (prisma.comfyConnection.findFirst as any).mockResolvedValue({
      id: 'connection-1',
      userId: 'user-1',
      name: 'GPU',
      baseUrl: 'http://10.0.0.5:8188',
      enabled: true,
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ queue_running: [['item']], queue_pending: [['one'], ['two']] }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            entries: [
              { t: '2026-09-04T16:00:00', m: 'Executing workflow\n' },
              { t: '2026-09-04T16:00:01', m: 'api_key=isk_do-not-expose-1234567890\n' },
            ],
          }),
          { status: 200 }
        )
      );
    vi.stubGlobal('fetch', fetchMock);
    const request = createMockRequest({
      user: { id: 'user-1' } as any,
      params: { id: 'connection-1' },
    });
    const response = createMockResponse();
    (response as any).set = vi.fn();

    await callRoute('GET', '/connections/:id/report', request, response);

    expect(prisma.comfyConnection.findFirst).toHaveBeenCalledWith({
      where: { id: 'connection-1', userId: 'user-1' },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.every(([, init]) => init.redirect === 'manual')).toBe(true);
    const body = (response.json as any).mock.calls[0][0];
    expect(body.report).toMatchObject({
      connectionId: 'connection-1',
      connectionName: 'GPU',
      queue: { available: true, running: 1, pending: 2 },
      logs: { available: true },
    });
    expect(JSON.stringify(body)).not.toContain('do-not-expose');
    expect(response.set).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
  });

  it('stores a validated workflow and its hash', async () => {
    const now = new Date();
    (prisma.comfyConnection.findFirst as any).mockResolvedValue({
      id: baseRecipeInput.connectionId,
    });
    (prisma.generationRecipe.findFirst as any).mockResolvedValue(null);
    (prisma.generationRecipe.create as any).mockImplementation(({ data }: any) => ({
      id: 'recipe-1',
      ...data,
      workflowVersion: 1,
      lastTriggeredAt: null,
      lastEvaluationLock: null,
      createdAt: now,
      updatedAt: now,
      connection: {
        id: baseRecipeInput.connectionId,
        userId: 'user-1',
        name: 'GPU',
        baseUrl: 'http://10.0.0.5:8188',
        enabled: true,
        createdAt: now,
        updatedAt: now,
      },
    }));
    const request = createMockRequest({ user: { id: 'user-1' } as any, body: baseRecipeInput });
    const response = createMockResponse();

    await callRoute('POST', '/recipes', request, response);

    const createData = (prisma.generationRecipe.create as any).mock.calls[0][0].data;
    expect(createData.workflowHash).toMatch(/^[a-f0-9]{64}$/);
    expect(createData.workflow).toEqual(workflow);
    expect(response.status).toHaveBeenCalledWith(201);
  });

  it('stores workflows that contain per-account upload credentials', async () => {
    const now = new Date();
    (prisma.comfyConnection.findFirst as any).mockResolvedValue({
      id: baseRecipeInput.connectionId,
    });
    (prisma.generationRecipe.findFirst as any).mockResolvedValue(null);
    (prisma.generationRecipe.create as any).mockImplementation(({ data }: any) => ({
      id: 'recipe-1',
      ...data,
      workflowVersion: 1,
      lastTriggeredAt: null,
      lastEvaluationLock: null,
      createdAt: now,
      updatedAt: now,
      connection: {
        id: baseRecipeInput.connectionId,
        userId: 'user-1',
        name: 'GPU',
        baseUrl: 'http://10.0.0.5:8188',
        enabled: true,
        createdAt: now,
        updatedAt: now,
      },
    }));
    const workflowWithKeys = {
      ...workflow,
      '2': { ...workflow['2'], inputs: { ...workflow['2'].inputs, api_key: 'account-one' } },
      '3': {
        class_type: 'IsekaiUpload',
        inputs: { image: ['1', 0], title: 'Second account', api_key: 'account-two' },
      },
    };
    const request = createMockRequest({
      user: { id: 'user-1' } as any,
      body: {
        ...baseRecipeInput,
        workflow: workflowWithKeys,
      },
    });
    const response = createMockResponse();

    await callRoute('POST', '/recipes', request, response);

    expect((prisma.generationRecipe.create as any).mock.calls[0][0].data.workflow).toEqual(
      workflowWithKeys
    );
    expect(response.status).toHaveBeenCalledWith(201);
  });

  it('accepts equal rule values and unbounded scheduled quantities', async () => {
    const now = new Date();
    (prisma.comfyConnection.findFirst as any).mockResolvedValue({
      id: baseRecipeInput.connectionId,
    });
    (prisma.generationRecipe.findFirst as any).mockResolvedValue(null);
    (prisma.generationRecipe.create as any).mockImplementation(({ data }: any) => ({
      id: 'recipe-1',
      ...data,
      workflowVersion: 1,
      lastTriggeredAt: null,
      lastEvaluationLock: null,
      createdAt: now,
      updatedAt: now,
      connection: {
        id: baseRecipeInput.connectionId,
        userId: 'user-1',
        name: 'GPU',
        baseUrl: 'http://10.0.0.5:8188',
        enabled: true,
        createdAt: now,
        updatedAt: now,
      },
    }));
    const request = createMockRequest({
      user: { id: 'user-1' } as any,
      body: {
        ...baseRecipeInput,
        lowWatermark: 100,
        targetStock: 100,
        scheduledQuantity: 999,
        checkIntervalMinutes: 7,
      },
    });
    const response = createMockResponse();

    await callRoute('POST', '/recipes', request, response);

    expect((prisma.generationRecipe.create as any).mock.calls[0][0].data).toMatchObject({
      lowWatermark: 100,
      targetStock: 100,
      scheduledQuantity: 999,
      cooldownMinutes: 7,
    });
    expect(response.status).toHaveBeenCalledWith(201);
  });

  it('refuses a number of images that would fill the memory', async () => {
    const call = (path: string, body: object) =>
      callRoute(
        'POST',
        path,
        createMockRequest({ user: { id: 'user-1' } as any, params: { id: 'recipe-1' }, body }),
        createMockResponse()
      );
    (prisma.generationRecipe.findFirst as any).mockResolvedValue({
      id: 'recipe-1',
      connection: { enabled: true, unreachableSince: null },
    });
    await expect(call('/recipes/:id/run', { quantity: 10_001 })).rejects.toThrow('10000');
    for (const field of ['scheduledQuantity', 'targetStock']) {
      await expect(call('/recipes', { ...baseRecipeInput, [field]: 1e9 })).rejects.toThrow('10000');
    }
  });

  it('creates immutable run snapshots for manual generation', async () => {
    const now = new Date();
    const recipe = {
      id: '22222222-2222-4222-8222-222222222222',
      userId: 'user-1',
      maxPerRun: 1,
      workflow,
      workflowHash: 'a'.repeat(64),
      workflowVersion: 3,
      outputPolicy: 'manual_review',
      connection: { enabled: true },
    };
    (prisma.generationRecipe.findFirst as any).mockResolvedValue(recipe);
    (prisma.generationRun.count as any).mockResolvedValue(0);
    (prisma.generationRun.createMany as any).mockResolvedValue({ count: 2 });
    (prisma.generationRun.findMany as any).mockImplementation(({ where }: any) =>
      where.id.in.map((id: string) => ({
        id,
        recipeId: recipe.id,
        outputKey: `${id}:0`,
        status: 'queued',
        trigger: 'manual',
        workflowVersion: 3,
        comfyPromptId: null,
        errorMessage: null,
        submittedAt: null,
        completedAt: null,
        createdAt: now,
        updatedAt: now,
      }))
    );
    const request = createMockRequest({
      user: { id: 'user-1' } as any,
      params: { id: recipe.id },
      body: { quantity: 2 },
    });
    const response = createMockResponse();

    await callRoute('POST', '/recipes/:id/run', request, response);

    const rows = (prisma.generationRun.createMany as any).mock.calls[0][0].data;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      recipeId: recipe.id,
      workflowVersion: 3,
      trigger: 'manual',
      outputPolicy: 'manual_review',
    });
    expect(rows[0]).not.toHaveProperty('workflow');
    expect(prisma.generationWorkflow.createMany).toHaveBeenCalledWith({
      data: [{ userId: 'user-1', workflowHash: 'a'.repeat(64), workflow }],
      skipDuplicates: true,
    });
    expect(queueGenerationRunNonFatal).toHaveBeenCalledTimes(2);
    expect(response.status).toHaveBeenCalledWith(202);
  });

  it('does not queue another manual batch while the generator is active', async () => {
    const recipe = {
      id: '22222222-2222-4222-8222-222222222222',
      userId: 'user-1',
      workflow,
      workflowHash: 'a'.repeat(64),
      workflowVersion: 3,
      outputPolicy: 'manual_review',
      connection: { enabled: true },
    };
    (prisma.generationRecipe.findFirst as any).mockResolvedValue(recipe);
    (prisma.generationRun.count as any).mockResolvedValue(1);
    const request = createMockRequest({
      user: { id: 'user-1' } as any,
      params: { id: recipe.id },
      body: { quantity: 1 },
    });
    const response = createMockResponse();

    await expect(callRoute('POST', '/recipes/:id/run', request, response)).rejects.toMatchObject({
      statusCode: 409,
      message: 'This generator already has queued or running work',
    });

    expect(prisma.generationRun.createMany).not.toHaveBeenCalled();
    expect(queueGenerationRunNonFatal).not.toHaveBeenCalled();
  });

  it('paginates completed run history without loading the full table', async () => {
    const now = new Date();
    const rows = ['run-3', 'run-2', 'run-1'].map((id) => ({
      id,
      createdAt: now,
      updatedAt: now,
      submittedAt: now,
      completedAt: now,
    }));
    (prisma.generationRun.findMany as any).mockResolvedValue(rows);
    const request = createMockRequest({
      user: { id: 'user-1' } as any,
      query: { scope: 'history', limit: '2' },
    });
    const response = createMockResponse();

    await callRoute('GET', '/runs', request, response);

    expect(prisma.generationRun.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: 'user-1',
          status: { notIn: ['queued', 'submitted'] },
        },
        take: 3,
      })
    );
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        runs: expect.arrayContaining([expect.objectContaining({ id: 'run-3' })]),
        hasMore: true,
        nextCursor: 'run-2',
      })
    );
  });

  it('returns a sanitized report for an owned ComfyUI run', async () => {
    const promptId = '33333333-3333-4333-8333-333333333333';
    (prisma.generationRun.findFirst as any).mockResolvedValue({
      id: 'run-1',
      status: 'failed',
      comfyPromptId: promptId,
      storedWorkflow: {
        workflow: {
          '8': { class_type: 'IsekaiUpload', _meta: { title: 'Account upload' }, inputs: {} },
        },
      },
      createdAt: new Date('2026-09-04T08:00:00.000Z'),
      recipe: { connection: { name: 'GPU', baseUrl: 'http://10.0.0.5:8188' } },
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            [promptId]: {
              status: {
                status_str: 'error',
                messages: [
                  [
                    'execution_error',
                    {
                      timestamp: 1_788_514_586_515,
                      node_id: '8',
                      node_type: 'IsekaiUpload',
                      exception_message: 'Upload failed',
                      current_inputs: { api_key: ['do-not-expose'] },
                    },
                  ],
                ],
              },
            },
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ queue_running: [], queue_pending: [] }), { status: 200 })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            entries: [
              { t: '2026-09-04T16:00:00', m: 'Executing workflow\n' },
              { t: '2026-09-04T16:00:01', m: 'api_key=isk_do-not-expose-1234567890\n' },
            ],
          }),
          { status: 200 }
        )
      );
    vi.stubGlobal('fetch', fetchMock);
    const request = createMockRequest({
      user: { id: 'user-1' } as any,
      params: { id: 'run-1' },
    });
    const response = createMockResponse();

    await callRoute('GET', '/runs/:id/report', request, response);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls.every(([, init]) => init.redirect === 'manual')).toBe(true);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      `http://10.0.0.5:8188/history/${promptId}`,
      expect.any(Object)
    );
    const body = (response.json as any).mock.calls[0][0];
    expect(body.report).toMatchObject({
      runId: 'run-1',
      promptId,
      connectionName: 'GPU',
      state: 'failed',
    });
    expect(body.report.events[0].message).toBe('Account upload: Upload failed');
    expect(body.report.logs).toMatchObject({ available: true, errorMessage: null });
    expect(body.report.logs.entries[0].message).toBe('Executing workflow\n');
    expect(JSON.stringify(body)).not.toContain('do-not-expose');
  });

  it('keeps the Core error visible after ComfyUI history is cleared', async () => {
    const promptId = '44444444-4444-4444-8444-444444444444';
    (prisma.generationRun.findFirst as any).mockResolvedValue({
      id: 'run-2',
      status: 'failed',
      comfyPromptId: promptId,
      errorMessage: 'Upload node rejected an input',
      storedWorkflow: { workflow: {} },
      createdAt: new Date('2026-09-04T08:00:00.000Z'),
      completedAt: new Date('2026-09-04T08:02:00.000Z'),
      recipe: { connection: { name: 'GPU', baseUrl: 'http://10.0.0.5:8188' } },
    });
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response('{}', { status: 200 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ queue_running: [], queue_pending: [] }), { status: 200 })
        )
        .mockResolvedValueOnce(new Response(JSON.stringify({ entries: [] }), { status: 200 }))
    );
    const request = createMockRequest({
      user: { id: 'user-1' } as any,
      params: { id: 'run-2' },
    });
    const response = createMockResponse();

    await callRoute('GET', '/runs/:id/report', request, response);

    expect((response.json as any).mock.calls[0][0].report).toMatchObject({
      state: 'failed',
      events: [{ type: 'failed', message: 'Upload node rejected an input' }],
    });
  });

  describe('failures', () => {
    const now = new Date('2027-01-01T00:00:00.000Z');
    const offline = {
      id: 'connection-1',
      baseUrl: 'http://gpu.test:8188',
      enabled: true,
      unreachableSince: now,
    };
    const recipe = {
      id: 'recipe-1',
      userId: 'user-1',
      workflow,
      workflowHash: 'saved',
      triggerMode: 'inventory',
      connectionId: baseRecipeInput.connectionId,
      connection: { ...offline, unreachableSince: null, createdAt: now, updatedAt: now },
      lastTriggeredAt: null,
      lastEvaluationLock: null,
      createdAt: now,
      updatedAt: now,
    };
    const failedRun = {
      id: 'run-1',
      recipeId: 'recipe-1',
      status: 'failed',
      attempt: 1,
      submittedAt: null,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
      recipe: { connection: recipe.connection },
    };
    const call = async (method: string, path: string, body: unknown = {}) => {
      const response = createMockResponse();
      const request = createMockRequest({
        user: { id: 'user-1' } as any,
        params: { id: 'some-id' },
        body,
      });
      await callRoute(method, path, request, response);
      return response;
    };

    beforeEach(() => {
      (prisma.generationRecipe.findFirst as any).mockResolvedValue(recipe);
      (prisma.generationRecipe.update as any).mockResolvedValue(recipe);
      (prisma.generationRun.findFirst as any).mockResolvedValue(failedRun);
      (prisma.generationRun.updateMany as any).mockResolvedValue({ count: 1 });
      (prisma.generationRun.findUniqueOrThrow as any).mockResolvedValue(failedRun);
      (prisma.comfyConnection.findFirst as any).mockResolvedValue(recipe.connection);
      (prisma.comfyConnection.updateMany as any).mockResolvedValue({ count: 1 });
    });

    it('counts up the attempt of a retried run, so it gets a new prompt id', async () => {
      const response = await call('POST', '/runs/:id/retry');
      expect(prisma.generationRun.updateMany).toHaveBeenCalledWith({
        where: { id: 'run-1', status: 'failed', attempt: 1 },
        data: expect.objectContaining({
          status: 'queued',
          attempt: { increment: 1 },
          comfyPromptId: null,
        }),
      });
      expect(queueGenerationRunNonFatal).toHaveBeenCalledWith('run-1');
      expect(response.status).toHaveBeenCalledWith(202);
    });

    it('retries a run once when two requests arrive together', async () => {
      (prisma.generationRun.updateMany as any).mockResolvedValue({ count: 0 });
      await expect(call('POST', '/runs/:id/retry')).rejects.toMatchObject({ statusCode: 409 });
      expect(queueGenerationRunNonFatal).not.toHaveBeenCalled();
    });

    it('queues nothing while ComfyUI is offline', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
      (prisma.generationRecipe.findFirst as any).mockResolvedValue({
        ...recipe,
        connection: offline,
      });
      (prisma.generationRun.findFirst as any).mockResolvedValue({
        ...failedRun,
        recipe: { connection: offline },
      });
      const refused = { statusCode: 409, message: expect.stringContaining('ComfyUI is offline') };
      await expect(call('POST', '/recipes/:id/run')).rejects.toMatchObject(refused);
      await expect(call('POST', '/runs/:id/retry')).rejects.toMatchObject(refused);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('resumes a paused generator with a clean count', async () => {
      await call('POST', '/recipes/:id/resume');
      expect(prisma.generationRecipe.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { pausedAt: null, pauseReason: null, consecutiveFailures: 0, nextAttemptAt: null },
        })
      );
    });

    it('keeps the saved workflow when an update leaves it out', async () => {
      const { workflow: _workflow, ...withoutWorkflow } = baseRecipeInput;
      await call('PUT', '/recipes/:id', withoutWorkflow);
      const { data } = (prisma.generationRecipe.update as any).mock.calls[0][0];
      expect(data).not.toHaveProperty('workflow');
      expect(data).not.toHaveProperty('workflowHash');
      expect(data.workflowVersion).toBeUndefined();
    });

    it('starts the count again when the workflow changes, and leaves the pause', async () => {
      (prisma.generationRecipe.findFirst as any).mockResolvedValue({
        ...recipe,
        triggerMode: 'scheduled_batch',
      });
      await call('PUT', '/recipes/:id', {
        ...baseRecipeInput,
        triggerMode: 'scheduled_batch',
        scheduleTime: '09:00',
      });
      const { data } = (prisma.generationRecipe.update as any).mock.calls[0][0];
      expect(data).toMatchObject({ consecutiveFailures: 0, nextAttemptAt: null });
      expect(data).not.toHaveProperty('pausedAt');
    });

    it('leaves the workflows out of the list and returns one with its generator', async () => {
      (prisma.generationRecipe.findMany as any).mockResolvedValue([]);
      await call('GET', '/recipes');
      expect((prisma.generationRecipe.findMany as any).mock.calls[0][0].omit).toEqual({
        workflow: true,
      });
      const response = await call('GET', '/recipes/:id');
      expect((response.json as any).mock.calls[0][0].recipe.workflow).toEqual(workflow);
    });

    it('saves the result of a connection test', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 500 })));
      await expect(call('POST', '/connections/:id/test')).rejects.toMatchObject({
        statusCode: 502,
      });
      expect(prisma.comfyConnection.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ lastError: 'ComfyUI returned HTTP 500' }),
        })
      );
    });
  });
});
