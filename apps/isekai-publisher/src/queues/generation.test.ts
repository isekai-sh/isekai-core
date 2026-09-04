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

import { beforeAll, describe, expect, it, vi } from 'vitest';

process.env.REDIS_URL = 'redis://localhost:6379';

vi.mock('bullmq', () => ({
  Queue: class MockQueue {
    getJob = vi.fn().mockResolvedValue(null);
    add = vi.fn();
  },
  Worker: class MockWorker {
    on = vi.fn();
  },
}));

vi.mock('ioredis', () => ({ Redis: class MockRedis {} }));
vi.mock('../db/index.js', () => ({ prisma: {} }));

let injectGenerationContext: typeof import('./generation.js').injectGenerationContext;

beforeAll(async () => {
  ({ injectGenerationContext } = await import('./generation.js'));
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
});
