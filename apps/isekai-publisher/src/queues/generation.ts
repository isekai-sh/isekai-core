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

import { createHash } from 'node:crypto';
import { DelayedError, Job, Queue, Worker } from 'bullmq';
import {
  ComfyUnreachableError,
  comfyPromptIdFor,
  finishGenerationRun,
  readComfyJson,
  recordComfyAnswer,
  recordComfyFailure,
} from '@isekai/shared';
import { logQueueError } from '@isekai/shared/redis';
import { logFailure } from '@isekai/shared/service';
import { prisma } from '../db/index.js';
import { readComfyHistoryOutcome } from '../lib/comfy-history.js';
import { queueRedis } from '../lib/queue-redis.js';
import { counted } from '../lib/running-jobs.js';

export const GENERATION_QUEUE_NAME = 'generation-dispatch';

export interface GenerationJobData {
  runId: string;
}

interface WorkflowNode {
  class_type: string;
  inputs: Record<string, unknown>;
  [key: string]: unknown;
}

type Workflow = Record<string, WorkflowNode>;

const COMFY_SEED_RANGE = 1_125_899_906_842_625n;
const POOL_RETRY_DELAY_MS = 5_000;

function seedForRun(runId: string, nodeId: string): number {
  const digest = createHash('sha256').update(`${runId}:${nodeId}:seed`).digest('hex');
  return Number(BigInt(`0x${digest.slice(0, 16)}`) % COMFY_SEED_RANGE);
}

function poolLockKey(baseUrl: string): bigint {
  const digest = createHash('sha256').update(`comfy-pool:${baseUrl}`).digest('hex');
  return BigInt.asIntN(64, BigInt(`0x${digest.slice(0, 16)}`));
}

/** A proxy in front of ComfyUI answers with these while ComfyUI itself is down. */
const GATEWAY_ERRORS = [502, 503, 504];

/** The database failed, not the run. It stays queued and is dispatched again. */
function isDatabaseError(error: unknown): boolean {
  return error instanceof Error && error.name.startsWith('PrismaClient');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isComfyQueueBusy(value: unknown): boolean {
  if (!isRecord(value)) return true;
  if (!Array.isArray(value.queue_running) || !Array.isArray(value.queue_pending)) return true;
  const running = value.queue_running.length;
  const pending = value.queue_pending.length;
  return running + pending > 0;
}

export const generationQueue = new Queue<GenerationJobData>(GENERATION_QUEUE_NAME, {
  connection: queueRedis,
  defaultJobOptions: {
    attempts: 1,
    removeOnComplete: { age: 48 * 3600, count: 5000 },
    removeOnFail: { age: 7 * 24 * 3600, count: 5000 },
  },
});

export function injectGenerationContext(
  workflowValue: unknown,
  runId: string,
  outputKey: string,
  outputPolicy: 'manual_review' | 'direct_to_draft'
): Workflow {
  const workflow = structuredClone(workflowValue) as Workflow;
  for (const [nodeId, node] of Object.entries(workflow)) {
    if (node?.inputs && typeof node.inputs.seed === 'number') {
      node.inputs.seed = seedForRun(runId, nodeId);
    }
  }

  const uploadNodes = Object.values(workflow).filter(
    (node) => node?.class_type === 'IsekaiUpload' && node.inputs
  );
  if (uploadNodes.length === 0) {
    throw new Error('Saved workflow must contain at least one Upload to Isekai node');
  }

  for (const uploadNode of uploadNodes) {
    // A workflow author explicitly choosing the QA gate must keep that choice.
    // The recipe-level destination remains the default for every other upload.
    if (uploadNode.inputs.submission_policy !== 'Use QA decision') {
      uploadNode.inputs.submission_policy =
        outputPolicy === 'direct_to_draft' ? 'Direct to draft' : 'Manual review';
    }
  }

  // A single upload can be linked directly to its Core run. Multi-account
  // workflows complete as a whole through ComfyUI history reconciliation.
  if (uploadNodes.length === 1) {
    uploadNodes[0].inputs.generation_run_id = runId;
    uploadNodes[0].inputs.generation_output_key = outputKey;
  } else {
    for (const uploadNode of uploadNodes) {
      uploadNode.inputs.generation_run_id = '';
      uploadNode.inputs.generation_output_key = '';
    }
  }
  return workflow;
}

export async function dispatchRun(job: Job<GenerationJobData>) {
  const run = await prisma.generationRun.findUnique({
    where: { id: job.data.runId },
    include: { recipe: { include: { connection: true } }, storedWorkflow: true },
  });
  if (!run) throw new Error(`Generation run ${job.data.runId} no longer exists`);
  if (run.status !== 'queued') return { skipped: true, status: run.status };

  const promptId = comfyPromptIdFor(run.id, run.attempt);
  let result;
  try {
    if (!run.recipe.connection.enabled) throw new Error('ComfyUI connection is disabled');

    const workflow = injectGenerationContext(
      run.storedWorkflow.workflow,
      run.id,
      run.outputKey,
      run.outputPolicy
    );
    const baseUrl = run.recipe.connection.baseUrl;
    result = await prisma.$transaction(
      async (tx) => {
        // PostgreSQL's advisory-lock function returns `void`, which Prisma cannot
        // deserialize. Casting it preserves the blocking lock call and returns a
        // harmless scalar value to the client.
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(${poolLockKey(baseUrl)})::text AS lock_acquired`;

        const current = await tx.generationRun.findUnique({
          where: { id: run.id },
          select: { status: true, attempt: true },
        });
        if (!current || current.status !== 'queued' || current.attempt !== run.attempt) {
          return { kind: 'skipped' as const, status: current?.status ?? 'deleted' };
        }

        const [submittedRun, oldestQueuedRun] = await Promise.all([
          tx.generationRun.findFirst({
            where: {
              status: 'submitted',
              recipe: { connection: { baseUrl } },
            },
            select: { id: true },
          }),
          tx.generationRun.findFirst({
            where: {
              status: 'queued',
              recipe: { connection: { baseUrl } },
              // An automatic run waits after a failure, and lets others go first
              OR: [
                { trigger: 'manual' },
                { recipe: { nextAttemptAt: null } },
                { recipe: { nextAttemptAt: { lte: new Date() } } },
              ],
            },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            select: { id: true },
          }),
        ]);
        if (submittedRun || oldestQueuedRun?.id !== run.id) {
          return { kind: 'deferred' as const, reason: 'another Core run goes first' };
        }

        let history: unknown;
        let queue: unknown;
        try {
          [history, queue] = await Promise.all([
            readComfyJson(baseUrl, `/history/${encodeURIComponent(promptId)}`),
            readComfyJson(baseUrl, '/queue'),
          ]);
        } catch (error) {
          if (!(error instanceof ComfyUnreachableError)) throw error;
          await recordComfyFailure(prisma, baseUrl, error.message);
          return { kind: 'deferred' as const, reason: 'ComfyUI status is temporarily unavailable' };
        }
        await recordComfyAnswer(prisma, baseUrl);

        const historyOutcome = readComfyHistoryOutcome(history, promptId);
        if (historyOutcome) {
          await finishGenerationRun(
            tx,
            { id: run.id, recipeId: run.recipeId, where: { status: 'queued' } },
            historyOutcome.status === 'completed'
              ? historyOutcome
              : { ...historyOutcome, countsAsFailure: true },
            { data: { comfyPromptId: promptId } }
          );
          return { kind: 'recovered' as const, status: historyOutcome.status };
        }

        if (isComfyQueueBusy(queue)) {
          return { kind: 'deferred' as const, reason: 'ComfyUI is busy' };
        }

        let response: Response;
        let responseText: string;
        try {
          response = await fetch(`${baseUrl}/prompt`, {
            method: 'POST',
            redirect: 'manual',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              prompt: workflow,
              client_id: `isekai-core-${run.userId}`,
              prompt_id: promptId,
            }),
            signal: AbortSignal.timeout(15000),
          });
          responseText = await response.text();
        } catch {
          // A timed-out POST may still have reached ComfyUI. Keep the run queued;
          // the next attempt checks history by the same prompt ID before resubmitting.
          return { kind: 'deferred' as const, reason: 'ComfyUI submission is being verified' };
        }

        let responseBody: Record<string, unknown> = {};
        try {
          responseBody = JSON.parse(responseText) as Record<string, unknown>;
        } catch {
          // The status and bounded response text below are enough for a useful error.
        }

        if (GATEWAY_ERRORS.includes(response.status)) {
          await recordComfyFailure(prisma, baseUrl, `ComfyUI returned HTTP ${response.status}`);
          return { kind: 'deferred' as const, reason: 'ComfyUI is temporarily unavailable' };
        }
        if (!response.ok) {
          const detail =
            typeof responseBody.error === 'object'
              ? JSON.stringify(responseBody.error)
              : responseText.slice(0, 500);
          throw new Error(`ComfyUI returned HTTP ${response.status}: ${detail}`);
        }
        if (responseBody.prompt_id !== promptId) {
          throw new Error('ComfyUI returned an unexpected prompt ID');
        }

        await tx.generationRun.updateMany({
          where: { id: run.id, status: 'queued' },
          data: {
            status: 'submitted',
            comfyPromptId: promptId,
            submittedAt: new Date(),
            errorMessage: null,
          },
        });

        return { kind: 'dispatched' as const, promptId };
      },
      { maxWait: 10_000, timeout: 30_000 }
    );
  } catch (error) {
    if (isDatabaseError(error)) throw error;
    const message = error instanceof Error ? error.message : 'Unknown generation dispatch error';
    await prisma.$transaction((tx) =>
      finishGenerationRun(
        tx,
        {
          id: run.id,
          recipeId: run.recipeId,
          where: { status: 'queued', attempt: run.attempt },
        },
        {
          status: 'failed',
          errorMessage: message,
          // Switching a connection off says nothing about the workflow
          countsAsFailure: run.recipe.connection.enabled,
        }
      )
    );
    throw error;
  }

  if (result.kind === 'deferred') {
    await job.moveToDelayed(Date.now() + POOL_RETRY_DELAY_MS, job.token);
    throw new DelayedError(`Waiting for ComfyUI pool: ${result.reason}`);
  }
  return result;
}

export const generationWorker = new Worker<GenerationJobData>(
  GENERATION_QUEUE_NAME,
  counted(dispatchRun),
  {
    connection: queueRedis,
    concurrency: 2,
    lockDuration: 45_000,
  }
);

export async function queueGenerationRun(runId: string): Promise<void> {
  const jobId = `generation-${runId}`;
  const existing = await generationQueue.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    if (state === 'waiting' || state === 'delayed' || state === 'active') return;
    await existing.remove();
  }
  await generationQueue.add('dispatch', { runId }, { jobId });
}

generationQueue.on('error', logQueueError('Generation'));
generationWorker.on('error', logQueueError('Generation'));
generationWorker.on('completed', (job) => {
  console.log(`[Generation] Dispatched run ${job.data.runId}`);
});

generationWorker.on('failed', (job, error) => {
  logFailure(`[Generation] Failed to dispatch run ${job?.data.runId ?? 'unknown'}:`, error);
});
