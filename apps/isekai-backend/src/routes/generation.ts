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

import { randomUUID } from 'node:crypto';
import {
  ComfyUnreachableError,
  NO_GENERATOR_FAILURES,
  checkComfyServer,
  readComfyJson,
  recordComfyAnswer,
  recordComfyFailure,
} from '@isekai/shared';
import { Router } from 'express';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { savedNextRun } from '@isekai/shared';
import { serverTimeZone } from '@isekai/shared/env';
import { firstRun } from '@isekai/shared/schedule';
import { prisma } from '../db/index.js';
import type { Prisma } from '../db/index.js';
import { buildComfyLogEntries, buildComfyRunReport } from '../lib/comfy-run-report.js';
import { env } from '../lib/env.js';
import { AppError } from '../middleware/error.js';
import { normalizeComfyBaseUrl, validateGenerationWorkflow } from '../lib/generation-workflow.js';
import { queueGenerationRunNonFatal } from '../queues/generation.js';

const router = Router();
/** Each image is a run with its own row, so a number without an end would stop the server */
const MAX_IMAGES = 10_000;
const ACTIVE_RUN_STATUSES = ['queued', 'submitted'] as const;
const DAYS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
] as const;

const connectionSchema = z.object({
  name: z.string().trim().min(1).max(100),
  baseUrl: z.string().trim().url().max(500),
  enabled: z.boolean().default(true),
});

const recipeSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    description: z.string().trim().max(500).optional().nullable(),
    connectionId: z.string().uuid(),
    enabled: z.boolean().default(false),
    workflow: z.unknown(),
    triggerMode: z
      .enum(['manual', 'inventory', 'scheduled_inventory', 'scheduled_batch'])
      .default('manual'),
    outputPolicy: z.enum(['manual_review', 'direct_to_draft']).default('manual_review'),
    lowWatermark: z.number().int().min(0).max(MAX_IMAGES).default(5),
    targetStock: z.number().int().min(0).max(MAX_IMAGES).default(10),
    scheduledQuantity: z.number().int().min(1).max(MAX_IMAGES).default(1),
    scheduleTime: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .optional()
      .nullable(),
    daysOfWeek: z
      .array(z.enum(DAYS))
      .min(1)
      .max(7)
      .default([...DAYS]),
    checkIntervalMinutes: z.number().int().min(1).default(1),
  })
  .superRefine((data, context) => {
    if (data.triggerMode.startsWith('scheduled_') && !data.scheduleTime) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['scheduleTime'],
        message: 'Scheduled generators require a time of day',
      });
    }
    if (
      (data.triggerMode === 'inventory' || data.triggerMode === 'scheduled_inventory') &&
      data.outputPolicy !== 'direct_to_draft'
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['outputPolicy'],
        message: 'Draft stock replenishment requires Direct to draft output',
      });
    }
  });

function serializeConnection<T extends { createdAt: Date; updatedAt: Date }>(connection: T) {
  return {
    ...connection,
    createdAt: connection.createdAt.toISOString(),
    updatedAt: connection.updatedAt.toISOString(),
  };
}

function serializeRun<
  T extends {
    createdAt: Date;
    updatedAt: Date;
    submittedAt: Date | null;
    completedAt: Date | null;
  },
>(run: T) {
  return {
    ...run,
    createdAt: run.createdAt.toISOString(),
    updatedAt: run.updatedAt.toISOString(),
    submittedAt: run.submittedAt?.toISOString() ?? null,
    completedAt: run.completedAt?.toISOString() ?? null,
  };
}

function serializeRecipe<
  T extends {
    createdAt: Date;
    updatedAt: Date;
    lastTriggeredAt: Date | null;
    lastEvaluationLock: Date | null;
    nextRunAt: Date | null;
    nextRunTimezone: string | null;
    enabled: boolean;
    triggerMode: string;
    cooldownMinutes: number;
  },
>(recipe: T) {
  const { nextRunTimezone: _zone, ...fields } = recipe;
  const isScheduled = recipe.enabled && recipe.triggerMode.startsWith('scheduled_');
  return {
    ...fields,
    nextRunAt: (isScheduled && savedNextRun(recipe, serverTimeZone())?.toISOString()) || null,
    createdAt: recipe.createdAt.toISOString(),
    updatedAt: recipe.updatedAt.toISOString(),
    lastTriggeredAt: recipe.lastTriggeredAt?.toISOString() ?? null,
    lastEvaluationLock: recipe.lastEvaluationLock?.toISOString() ?? null,
    checkIntervalMinutes: recipe.cooldownMinutes,
  };
}

/** The first run of a schedule that is new, was edited or switched on. Always in the future. */
function startSchedule(data: { scheduleTime?: string | null; daysOfWeek?: string[] }) {
  const timeZone = serverTimeZone();
  const rule = { type: 'fixed_time', timeOfDay: data.scheduleTime, daysOfWeek: data.daysOfWeek };
  return { nextRunAt: firstRun(rule, new Date(), timeZone), nextRunTimezone: timeZone };
}

async function requireOwnedConnection(id: string, userId: string) {
  const connection = await prisma.comfyConnection.findFirst({ where: { id, userId } });
  if (!connection) throw new AppError(404, 'ComfyUI connection not found');
  return connection;
}

async function requireOwnedRecipe(id: string, userId: string) {
  const recipe = await prisma.generationRecipe.findFirst({
    where: { id, userId },
    include: { connection: true },
  });
  if (!recipe) throw new AppError(404, 'Generation recipe not found');
  return recipe;
}

/** A server marked as offline may be back: ask it before refusing. */
async function requireComfyAnswer(connection: { baseUrl: string; unreachableSince: Date | null }) {
  if (!connection.unreachableSince) return;
  const reason = await checkComfyServer(prisma, connection.baseUrl);
  if (reason) {
    throw new AppError(409, `ComfyUI is offline, so nothing was queued. ${reason}.`);
  }
}

async function readComfyLogs(baseUrl: string) {
  try {
    const response = await fetch(`${baseUrl}/internal/logs/raw`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      return {
        available: false,
        errorMessage: `ComfyUI returned HTTP ${response.status}`,
        entries: [],
      };
    }
    return {
      available: true,
      errorMessage: null,
      entries: buildComfyLogEntries(await response.json()),
    };
  } catch (error) {
    return {
      available: false,
      errorMessage: error instanceof Error ? error.message : 'Could not read ComfyUI logs',
      entries: [],
    };
  }
}

function queueLength(value: unknown, key: 'queue_running' | 'queue_pending'): number {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return 0;
  const entries = (value as Record<string, unknown>)[key];
  return Array.isArray(entries) ? entries.length : 0;
}

async function readComfyQueue(baseUrl: string) {
  try {
    const response = await fetch(`${baseUrl}/queue`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      return {
        available: false,
        errorMessage: `ComfyUI returned HTTP ${response.status}`,
        running: 0,
        pending: 0,
      };
    }
    const queue = await response.json();
    return {
      available: true,
      errorMessage: null,
      running: queueLength(queue, 'queue_running'),
      pending: queueLength(queue, 'queue_pending'),
    };
  } catch (error) {
    return {
      available: false,
      errorMessage: error instanceof Error ? error.message : 'Could not read ComfyUI queue',
      running: 0,
      pending: 0,
    };
  }
}

async function assertRecipeCanBeSaved(userId: string, data: z.infer<typeof recipeSchema>) {
  await requireOwnedConnection(data.connectionId, userId);
  if (data.outputPolicy === 'direct_to_draft' && !env.COMFYUI_ALLOW_DIRECT_TO_DRAFT) {
    throw new AppError(409, 'Direct-to-draft uploads are disabled on this Core instance');
  }
}

async function createRuns(
  recipe: Awaited<ReturnType<typeof requireOwnedRecipe>>,
  quantity: number,
  trigger: 'manual' | 'inventory' | 'scheduled'
) {
  const ids = Array.from({ length: quantity }, () => randomUUID());
  const outputKeys = ids.map((id) => `${id}:0`);

  const created = await prisma.$transaction(async (tx) => {
    // Serialize every enqueue path for this generator. The scheduler and API
    // can otherwise both observe an empty queue and create overlapping batches.
    await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "generation_recipes"
      WHERE "id" = ${recipe.id}
      FOR UPDATE
    `;

    const activeRuns = await tx.generationRun.count({
      where: { recipeId: recipe.id, status: { in: [...ACTIVE_RUN_STATUSES] } },
    });
    if (activeRuns > 0) return false;

    await tx.generationWorkflow.createMany({
      data: [
        {
          userId: recipe.userId,
          workflowHash: recipe.workflowHash,
          workflow: recipe.workflow as Prisma.InputJsonValue,
        },
      ],
      skipDuplicates: true,
    });
    await tx.generationRun.createMany({
      data: ids.map((id, index) => ({
        id,
        userId: recipe.userId,
        recipeId: recipe.id,
        outputKey: outputKeys[index],
        trigger,
        workflowHash: recipe.workflowHash,
        workflowVersion: recipe.workflowVersion,
        outputPolicy: recipe.outputPolicy,
      })),
    });
    return true;
  });

  if (!created) return null;

  await Promise.all(ids.map(queueGenerationRunNonFatal));
  return prisma.generationRun.findMany({
    where: { id: { in: ids } },
    orderBy: { createdAt: 'asc' },
  });
}

router.get('/connections', async (req, res) => {
  const connections = await prisma.comfyConnection.findMany({
    where: { userId: req.user!.id },
    include: { _count: { select: { recipes: true } } },
    orderBy: [{ name: 'asc' }, { createdAt: 'asc' }],
  });
  res.json({ connections: connections.map(serializeConnection) });
});

router.post('/connections', async (req, res) => {
  const data = connectionSchema.parse(req.body);
  let baseUrl: string;
  try {
    baseUrl = normalizeComfyBaseUrl(data.baseUrl);
  } catch (error) {
    throw new AppError(400, error instanceof Error ? error.message : 'Invalid ComfyUI URL');
  }

  const connection = await prisma.comfyConnection.create({
    data: { name: data.name, enabled: data.enabled, baseUrl, userId: req.user!.id },
  });
  res.status(201).json({ connection: serializeConnection(connection) });
});

router.put('/connections/:id', async (req, res) => {
  const userId = req.user!.id;
  const currentConnection = await requireOwnedConnection(req.params.id, userId);
  const data = connectionSchema.parse(req.body);
  let baseUrl: string;
  try {
    baseUrl = normalizeComfyBaseUrl(data.baseUrl);
  } catch (error) {
    throw new AppError(400, error instanceof Error ? error.message : 'Invalid ComfyUI URL');
  }

  if (baseUrl !== currentConnection.baseUrl) {
    const activeRun = await prisma.generationRun.findFirst({
      where: {
        status: { in: [...ACTIVE_RUN_STATUSES] },
        recipe: { connectionId: req.params.id },
      },
      select: { id: true },
    });
    if (activeRun) {
      throw new AppError(
        409,
        'Wait for queued and submitted runs to finish before changing the ComfyUI URL'
      );
    }
  }

  const connection = await prisma.comfyConnection.update({
    where: { id: req.params.id },
    data: {
      ...data,
      baseUrl,
      // What is saved about the old server, or from before it was switched off, says nothing
      ...(baseUrl !== currentConnection.baseUrl || (data.enabled && !currentConnection.enabled)
        ? { lastOkAt: null, unreachableSince: null, lastError: null }
        : {}),
    },
  });
  res.json({ connection: serializeConnection(connection) });
});

router.delete('/connections/:id', async (req, res) => {
  const userId = req.user!.id;
  await requireOwnedConnection(req.params.id, userId);
  const recipeCount = await prisma.generationRecipe.count({
    where: { connectionId: req.params.id },
  });
  if (recipeCount > 0) {
    throw new AppError(409, 'Delete or move this connection’s generation recipes first');
  }

  await prisma.comfyConnection.delete({ where: { id: req.params.id } });
  res.status(204).send();
});

router.post('/connections/:id/test', async (req, res) => {
  const connection = await requireOwnedConnection(req.params.id, req.user!.id);
  const startedAt = Date.now();
  try {
    const details = await readComfyJson(connection.baseUrl, '/system_stats');
    const latencyMs = Date.now() - startedAt;
    await recordComfyAnswer(prisma, connection.baseUrl);
    res.json({ ok: true, latencyMs, details });
  } catch (error) {
    if (!(error instanceof ComfyUnreachableError)) throw error;
    await recordComfyFailure(prisma, connection.baseUrl, error.message);
    throw new AppError(502, `Could not reach ComfyUI: ${error.message}`);
  }
});

router.get('/connections/:id/report', async (req, res) => {
  const connection = await requireOwnedConnection(req.params.id, req.user!.id);
  const [queue, logs] = await Promise.all([
    readComfyQueue(connection.baseUrl),
    readComfyLogs(connection.baseUrl),
  ]);

  res.set('Cache-Control', 'private, no-store');
  res.json({
    report: {
      connectionId: connection.id,
      connectionName: connection.name,
      fetchedAt: new Date().toISOString(),
      queue,
      logs,
    },
  });
});

router.get('/recipes', async (req, res) => {
  const userId = req.user!.id;
  const [recipes, availableStock] = await Promise.all([
    prisma.generationRecipe.findMany({
      where: { userId },
      // Up to 1 MB each, and only needed to edit one: GET /recipes/:id
      omit: { workflow: true },
      include: {
        connection: true,
        runs: { orderBy: { createdAt: 'desc' }, take: 5 },
        _count: { select: { runs: { where: { status: { in: [...ACTIVE_RUN_STATUSES] } } } } },
      },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    }),
    prisma.deviation.count({
      where: {
        userId,
        status: 'draft',
        scheduledAt: null,
        executionLockId: null,
        stashItemId: null,
        files: { some: {} },
      },
    }),
  ]);

  res.json({
    availableStock,
    recipes: recipes.map((recipe) => ({
      ...serializeRecipe(recipe),
      connection: serializeConnection(recipe.connection),
      runs: recipe.runs.map(serializeRun),
      activeRunCount: recipe._count.runs,
    })),
  });
});

router.get('/recipes/:id', async (req, res) => {
  const recipe = await requireOwnedRecipe(req.params.id, req.user!.id);
  res.json({
    recipe: { ...serializeRecipe(recipe), connection: serializeConnection(recipe.connection) },
  });
});

router.post('/recipes', async (req, res) => {
  const userId = req.user!.id;
  const data = recipeSchema.parse(req.body);
  await assertRecipeCanBeSaved(userId, data);

  let validatedWorkflow: ReturnType<typeof validateGenerationWorkflow>;
  try {
    validatedWorkflow = validateGenerationWorkflow(data.workflow);
  } catch (error) {
    throw new AppError(400, error instanceof Error ? error.message : 'Invalid workflow');
  }

  const maxOrder = await prisma.generationRecipe.findFirst({
    where: { userId },
    select: { sortOrder: true },
    orderBy: { sortOrder: 'desc' },
  });

  const recipe = await prisma.generationRecipe.create({
    data: {
      name: data.name,
      description: data.description || null,
      connectionId: data.connectionId,
      enabled: data.enabled,
      scheduleTime: data.scheduleTime || null,
      daysOfWeek: data.daysOfWeek,
      triggerMode: data.triggerMode,
      outputPolicy: data.outputPolicy,
      lowWatermark: data.lowWatermark,
      targetStock: data.targetStock,
      scheduledQuantity: data.scheduledQuantity,
      cooldownMinutes: data.checkIntervalMinutes,
      workflow: validatedWorkflow.workflow as Prisma.InputJsonValue,
      workflowHash: validatedWorkflow.workflowHash,
      ...startSchedule(data),
      userId,
      sortOrder: (maxOrder?.sortOrder ?? -1) + 1,
    },
    include: { connection: true },
  });

  res.status(201).json({ recipe: serializeRecipe(recipe) });
});

router.put('/recipes/:id', async (req, res) => {
  const userId = req.user!.id;
  const existing = await requireOwnedRecipe(req.params.id, userId);
  const data = recipeSchema.parse(req.body);
  await assertRecipeCanBeSaved(userId, data);

  // Without a workflow the saved one stays
  let validatedWorkflow: ReturnType<typeof validateGenerationWorkflow> | null = null;
  try {
    if (data.workflow !== undefined) validatedWorkflow = validateGenerationWorkflow(data.workflow);
  } catch (error) {
    throw new AppError(400, error instanceof Error ? error.message : 'Invalid workflow');
  }

  const scheduleChanged =
    (data.enabled && !existing.enabled) ||
    data.triggerMode !== existing.triggerMode ||
    (data.scheduleTime || null) !== existing.scheduleTime ||
    !isDeepStrictEqual(data.daysOfWeek, existing.daysOfWeek);
  const workflowChanged =
    validatedWorkflow !== null && validatedWorkflow.workflowHash !== existing.workflowHash;
  // Old failures say nothing about what runs from now on. A pause stays until Resume.
  const runsSomethingElse =
    workflowChanged ||
    data.connectionId !== existing.connectionId ||
    data.triggerMode !== existing.triggerMode;
  const recipe = await prisma.generationRecipe.update({
    where: { id: existing.id },
    data: {
      name: data.name,
      description: data.description || null,
      connectionId: data.connectionId,
      enabled: data.enabled,
      scheduleTime: data.scheduleTime || null,
      daysOfWeek: data.daysOfWeek,
      triggerMode: data.triggerMode,
      outputPolicy: data.outputPolicy,
      lowWatermark: data.lowWatermark,
      targetStock: data.targetStock,
      scheduledQuantity: data.scheduledQuantity,
      cooldownMinutes: data.checkIntervalMinutes,
      ...(validatedWorkflow
        ? {
            workflow: validatedWorkflow.workflow as Prisma.InputJsonValue,
            workflowHash: validatedWorkflow.workflowHash,
          }
        : {}),
      workflowVersion: workflowChanged ? { increment: 1 } : undefined,
      ...(scheduleChanged ? startSchedule(data) : {}),
      ...(runsSomethingElse ? { consecutiveFailures: 0, nextAttemptAt: null } : {}),
      // Only automatic generators are paused
      ...(data.triggerMode === 'manual' ? NO_GENERATOR_FAILURES : {}),
    },
    include: { connection: true },
  });

  res.json({ recipe: serializeRecipe(recipe) });
});

router.delete('/recipes/:id', async (req, res) => {
  const recipe = await requireOwnedRecipe(req.params.id, req.user!.id);
  const activeRuns = await prisma.generationRun.count({
    where: { recipeId: recipe.id, status: { in: [...ACTIVE_RUN_STATUSES] } },
  });
  if (activeRuns > 0) throw new AppError(409, 'Wait for active generation runs to finish');

  await prisma.generationRecipe.delete({ where: { id: recipe.id } });
  res.status(204).send();
});

router.post('/recipes/:id/resume', async (req, res) => {
  const existing = await requireOwnedRecipe(req.params.id, req.user!.id);
  const recipe = await prisma.generationRecipe.update({
    where: { id: existing.id },
    data: NO_GENERATOR_FAILURES,
    include: { connection: true },
  });
  res.json({ recipe: serializeRecipe(recipe) });
});

router.post('/recipes/:id/run', async (req, res) => {
  const recipe = await requireOwnedRecipe(req.params.id, req.user!.id);
  if (!recipe.connection.enabled) throw new AppError(409, 'The ComfyUI connection is disabled');

  const { quantity } = z
    .object({ quantity: z.number().int().min(1).max(MAX_IMAGES).default(1) })
    .parse(req.body);
  await requireComfyAnswer(recipe.connection);

  const runs = await createRuns(recipe, quantity, 'manual');
  if (!runs) throw new AppError(409, 'This generator already has queued or running work');
  res.status(202).json({ runs: runs.map(serializeRun) });
});

router.get('/runs', async (req, res) => {
  const userId = req.user!.id;
  const { recipeId, limit, cursor, scope } = z
    .object({
      recipeId: z.string().uuid().optional(),
      limit: z.coerce.number().int().min(1).max(100).default(30),
      cursor: z.string().uuid().optional(),
      scope: z.enum(['active', 'history', 'all']).default('all'),
    })
    .parse(req.query);
  const runs = await prisma.generationRun.findMany({
    where: {
      userId,
      ...(recipeId ? { recipeId } : {}),
      ...(scope === 'active'
        ? { status: { in: [...ACTIVE_RUN_STATUSES] } }
        : scope === 'history'
          ? { status: { notIn: [...ACTIVE_RUN_STATUSES] } }
          : {}),
    },
    include: {
      recipe: {
        select: {
          name: true,
          connection: { select: { id: true, name: true } },
        },
      },
      deviation: { select: { id: true, title: true, status: true } },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    take: limit + 1,
  });
  const hasMore = runs.length > limit;
  const page = hasMore ? runs.slice(0, limit) : runs;
  res.json({
    runs: page.map(serializeRun),
    hasMore,
    nextCursor: hasMore ? page.at(-1)?.id : null,
  });
});

router.get('/runs/:id/report', async (req, res) => {
  const run = await prisma.generationRun.findFirst({
    where: { id: req.params.id, userId: req.user!.id },
    select: {
      id: true,
      status: true,
      storedWorkflow: { select: { workflow: true } },
      comfyPromptId: true,
      errorMessage: true,
      createdAt: true,
      completedAt: true,
      recipe: {
        select: {
          connection: { select: { name: true, baseUrl: true } },
        },
      },
    },
  });
  if (!run) throw new AppError(404, 'Generation run not found');

  const fetchedAt = new Date().toISOString();
  if (!run.comfyPromptId) {
    const logs = await readComfyLogs(run.recipe.connection.baseUrl);
    res.json({
      report: {
        runId: run.id,
        promptId: null,
        connectionName: run.recipe.connection.name,
        coreStatus: run.status,
        state: 'not_submitted',
        queuePosition: null,
        fetchedAt,
        logs,
        events: [
          {
            type: 'queued',
            timestamp: run.createdAt.toISOString(),
            message:
              run.status === 'queued'
                ? 'Waiting for Core to submit the workflow to ComfyUI'
                : 'This run was not submitted to ComfyUI',
          },
        ],
      },
    });
    return;
  }

  try {
    const promptId = encodeURIComponent(run.comfyPromptId);
    const [historyResponse, queueResponse, logs] = await Promise.all([
      fetch(`${run.recipe.connection.baseUrl}/history/${promptId}`, {
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
      }),
      fetch(`${run.recipe.connection.baseUrl}/queue`, {
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
      }),
      readComfyLogs(run.recipe.connection.baseUrl),
    ]);
    if (!historyResponse.ok || !queueResponse.ok) {
      throw new Error(
        `ComfyUI returned HTTP ${!historyResponse.ok ? historyResponse.status : queueResponse.status}`
      );
    }

    const comfyReport = buildComfyRunReport(
      await historyResponse.json(),
      await queueResponse.json(),
      run.comfyPromptId,
      run.storedWorkflow.workflow
    );
    const report =
      comfyReport.state === 'not_found' && run.errorMessage
        ? {
            state: 'failed' as const,
            queuePosition: null,
            events: [
              {
                type: 'failed' as const,
                timestamp: run.completedAt?.toISOString() ?? null,
                message: run.errorMessage,
              },
            ],
          }
        : comfyReport;
    res.json({
      report: {
        runId: run.id,
        promptId: run.comfyPromptId,
        connectionName: run.recipe.connection.name,
        coreStatus: run.status,
        fetchedAt,
        logs,
        ...report,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown ComfyUI connection error';
    throw new AppError(502, `Could not read this run from ComfyUI: ${message}`);
  }
});

router.post('/runs/:id/retry', async (req, res) => {
  const run = await prisma.generationRun.findFirst({
    where: { id: req.params.id, userId: req.user!.id },
    include: { recipe: { select: { connection: true } } },
  });
  if (!run) throw new AppError(404, 'Generation run not found');
  if (run.status !== 'failed' && run.status !== 'timed_out') {
    throw new AppError(409, 'Only failed or timed-out runs can be retried');
  }
  await requireComfyAnswer(run.recipe.connection);

  const updated = await prisma.$transaction(async (tx) => {
    // ComfyUI answers a known prompt id with its old result, so every try has its own
    const retried = await tx.generationRun.updateMany({
      where: { id: run.id, status: run.status, attempt: run.attempt },
      data: {
        status: 'queued',
        attempt: { increment: 1 },
        comfyPromptId: null,
        errorMessage: null,
        submittedAt: null,
        completedAt: null,
      },
    });
    if (retried.count === 0) throw new AppError(409, 'This run was already retried');
    // Someone asked for it, so it does not wait after the last failure
    await tx.generationRecipe.update({
      where: { id: run.recipeId },
      data: { nextAttemptAt: null },
    });
    return tx.generationRun.findUniqueOrThrow({ where: { id: run.id } });
  });
  await queueGenerationRunNonFatal(run.id);
  res.status(202).json({ run: serializeRun(updated) });
});

export { router as generationRouter };
