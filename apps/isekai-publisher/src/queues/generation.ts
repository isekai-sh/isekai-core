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
import { Job, Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { prisma } from '../db/index.js';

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

function seedForRun(runId: string, nodeId: string): number {
  const digest = createHash('sha256').update(`${runId}:${nodeId}:seed`).digest('hex');
  return Number(BigInt(`0x${digest.slice(0, 16)}`) % COMFY_SEED_RANGE);
}

const redisUrl = process.env.REDIS_URL!;
const connection = new Redis(redisUrl, {
  maxRetriesPerRequest: null,
  tls: redisUrl.startsWith('rediss://') ? { rejectUnauthorized: false } : undefined,
});

export const generationQueue = new Queue<GenerationJobData>(GENERATION_QUEUE_NAME, {
  connection,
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
    uploadNode.inputs.submission_policy =
      outputPolicy === 'direct_to_draft' ? 'Direct to draft' : 'Manual review';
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

async function dispatchRun(job: Job<GenerationJobData>) {
  const run = await prisma.generationRun.findUnique({
    where: { id: job.data.runId },
    include: { recipe: { include: { connection: true } } },
  });
  if (!run) throw new Error(`Generation run ${job.data.runId} no longer exists`);
  if (run.status !== 'queued') return { skipped: true, status: run.status };

  try {
    if (!run.recipe.connection.enabled) throw new Error('ComfyUI connection is disabled');

    const workflow = injectGenerationContext(run.workflow, run.id, run.outputKey, run.outputPolicy);
    const response = await fetch(`${run.recipe.connection.baseUrl}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: workflow,
        client_id: `isekai-core-${run.userId}`,
        prompt_id: run.id,
      }),
      signal: AbortSignal.timeout(15000),
    });

    const responseText = await response.text();
    let responseBody: Record<string, unknown> = {};
    try {
      responseBody = JSON.parse(responseText) as Record<string, unknown>;
    } catch {
      // The status and bounded response text below are enough for a useful error.
    }

    if (!response.ok) {
      const detail =
        typeof responseBody.error === 'object'
          ? JSON.stringify(responseBody.error)
          : responseText.slice(0, 500);
      throw new Error(`ComfyUI returned HTTP ${response.status}: ${detail}`);
    }
    if (responseBody.prompt_id !== run.id) {
      throw new Error('ComfyUI returned an unexpected prompt ID');
    }

    await prisma.generationRun.updateMany({
      where: { id: run.id, status: 'queued' },
      data: {
        status: 'submitted',
        comfyPromptId: run.id,
        submittedAt: new Date(),
        errorMessage: null,
      },
    });

    return { promptId: run.id };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown generation dispatch error';
    await prisma.generationRun.updateMany({
      where: { id: run.id, status: 'queued' },
      data: { status: 'failed', errorMessage: message },
    });
    throw error;
  }
}

export const generationWorker = new Worker<GenerationJobData>(GENERATION_QUEUE_NAME, dispatchRun, {
  connection,
  concurrency: 2,
});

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

generationWorker.on('completed', (job) => {
  console.log(`[Generation] Dispatched run ${job.data.runId}`);
});

generationWorker.on('failed', (job, error) => {
  console.error(`[Generation] Failed to dispatch run ${job?.data.runId ?? 'unknown'}:`, error);
});
