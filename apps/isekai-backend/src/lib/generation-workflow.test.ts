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

import { describe, expect, it } from 'vitest';
import { normalizeComfyBaseUrl, validateGenerationWorkflow } from './generation-workflow.js';

const workflow = {
  '1': { class_type: 'KSampler', inputs: { seed: 1 } },
  '2': {
    class_type: 'IsekaiUpload',
    inputs: { image: ['1', 0], title: 'Generated', api_key: '' },
  },
};

describe('validateGenerationWorkflow', () => {
  it('accepts API-format workflows with one Isekai upload node', () => {
    const result = validateGenerationWorkflow(workflow);

    expect(result.uploadNodeIds).toEqual(['2']);
    expect(result.workflowHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('produces the same hash regardless of object key order', () => {
    const reordered = {
      '2': {
        inputs: { title: 'Generated', image: ['1', 0], api_key: '' },
        class_type: 'IsekaiUpload',
      },
      '1': { inputs: { seed: 1 }, class_type: 'KSampler' },
    };

    expect(validateGenerationWorkflow(reordered).workflowHash).toBe(
      validateGenerationWorkflow(workflow).workflowHash
    );
  });

  it('accepts multiple upload nodes with their account API keys', () => {
    const result = validateGenerationWorkflow({
      ...workflow,
      '2': { ...workflow['2'], inputs: { ...workflow['2'].inputs, api_key: 'account-one' } },
      '3': {
        class_type: 'IsekaiUpload',
        inputs: { image: ['1', 0], title: 'Second account', api_key: 'account-two' },
      },
    });

    expect(result.uploadNodeIds).toEqual(['2', '3']);
  });

  it('requires at least one Isekai upload node', () => {
    expect(() => validateGenerationWorkflow({ '1': workflow['1'] })).toThrow(
      'at least one Upload to Isekai node'
    );
  });

  it('rejects links to nodes that are not present in the workflow', () => {
    expect(() =>
      validateGenerationWorkflow({
        '2': workflow['2'],
      })
    ).toThrow('references missing node 1');
  });
});

describe('normalizeComfyBaseUrl', () => {
  it('normalizes a trailing slash', () => {
    expect(normalizeComfyBaseUrl('http://10.0.0.4:8188/')).toBe('http://10.0.0.4:8188');
  });

  it('rejects embedded credentials and unsupported protocols', () => {
    expect(() => normalizeComfyBaseUrl('http://user:pass@server:8188')).toThrow('not in the URL');
    expect(() => normalizeComfyBaseUrl('file:///tmp/comfy')).toThrow('HTTP or HTTPS');
  });
});
