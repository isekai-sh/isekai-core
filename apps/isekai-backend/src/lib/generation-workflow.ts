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

const MAX_WORKFLOW_BYTES = 1024 * 1024;
const ISEKAI_UPLOAD_CLASS_TYPE = 'IsekaiUpload';

export interface ComfyWorkflowNode {
  class_type: string;
  inputs: Record<string, unknown>;
  [key: string]: unknown;
}

export type ComfyWorkflow = Record<string, ComfyWorkflowNode>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableValue);
  }

  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, nested]) => [key, stableValue(nested)])
    );
  }

  return value;
}

export function validateGenerationWorkflow(value: unknown): {
  workflow: ComfyWorkflow;
  workflowHash: string;
  uploadNodeIds: string[];
} {
  if (!isRecord(value) || Object.keys(value).length === 0) {
    throw new Error('Workflow must be a non-empty ComfyUI API-format object');
  }

  const serialized = JSON.stringify(value);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_WORKFLOW_BYTES) {
    throw new Error('Workflow exceeds the 1 MB limit');
  }

  const uploadNodeIds: string[] = [];
  for (const [nodeId, node] of Object.entries(value)) {
    if (!isRecord(node) || typeof node.class_type !== 'string' || !isRecord(node.inputs)) {
      throw new Error(`Node ${nodeId} is not valid ComfyUI API-format JSON`);
    }
    if (node.class_type === ISEKAI_UPLOAD_CLASS_TYPE) uploadNodeIds.push(nodeId);

    for (const input of Object.values(node.inputs)) {
      if (
        Array.isArray(input) &&
        input.length === 2 &&
        typeof input[0] === 'string' &&
        typeof input[1] === 'number' &&
        !Object.hasOwn(value, input[0])
      ) {
        throw new Error(`Node ${nodeId} references missing node ${input[0]}`);
      }
    }
  }

  if (uploadNodeIds.length === 0) {
    throw new Error('Workflow must contain at least one Upload to Isekai node');
  }

  const stableJson = JSON.stringify(stableValue(value));
  return {
    workflow: JSON.parse(serialized) as ComfyWorkflow,
    workflowHash: createHash('sha256').update(stableJson).digest('hex'),
    uploadNodeIds,
  };
}

export function normalizeComfyBaseUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('ComfyUI URL must use HTTP or HTTPS');
  }
  if (url.username || url.password) {
    throw new Error('Put ComfyUI authentication in a private reverse proxy, not in the URL');
  }
  // An empty one has no search or hash but stays in the address, and would swallow the path
  if (/[?#]/.test(url.href)) {
    throw new Error('ComfyUI URL cannot contain a query string or fragment');
  }
  // Link-local: no ComfyUI is there, but cloud servers answer with their own credentials
  if (/^(169\.254\.|\[fe[89ab]|\[::ffff:a9fe:)/.test(url.hostname)) {
    throw new Error('This address cannot be a ComfyUI server');
  }

  return url.toString().replace(/\/$/, '');
}
