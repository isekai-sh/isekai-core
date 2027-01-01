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

  it.each(['http://nas/secret?', 'http://nas/secret#', 'http://nas/secret?a=1', 'http://nas/#?'])(
    'rejects %s, which would be asked instead of the paths of ComfyUI',
    (url) => {
      expect(() => normalizeComfyBaseUrl(url)).toThrow('query string or fragment');
    }
  );

  it.each([
    'http://169.254.169.254',
    'http://2852039166',
    'http://[fe80::1]:8188',
    'http://[::ffff:169.254.169.254]',
  ])('rejects %s, where cloud servers give out credentials', (url) => {
    expect(() => normalizeComfyBaseUrl(url)).toThrow('cannot be a ComfyUI server');
  });

  it.each([
    'http://127.0.0.1:8188',
    'http://192.168.1.5:8188',
    'http://[fd00::5]:8188',
    'https://fe80.test',
  ])('takes %s', (url) => {
    expect(normalizeComfyBaseUrl(url)).toBe(url);
  });
});
