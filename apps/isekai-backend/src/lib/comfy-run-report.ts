/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

export type ComfyRunState = 'pending' | 'running' | 'completed' | 'failed' | 'not_found';

export interface ComfyRunEvent {
  type: 'queued' | 'started' | 'cached' | 'completed' | 'failed' | 'interrupted';
  timestamp: string | null;
  message: string;
  nodeId?: string;
  nodeType?: string;
  nodeTitle?: string;
  exceptionType?: string;
  traceback?: string[];
}

export interface ComfyRunReport {
  state: ComfyRunState;
  queuePosition: number | null;
  events: ComfyRunEvent[];
}

export interface ComfyLogEntry {
  timestamp: string | null;
  message: string;
}

type NodeLabel = { type?: string; title?: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function timestamp(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return new Date(value).toISOString();
}

function boundedString(value: unknown, maxLength: number): string | undefined {
  return typeof value === 'string' ? value.slice(0, maxLength) : undefined;
}

function sanitizeLogMessage(value: string): string {
  return value
    .replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001b\\))/g, '')
    .replace(/isk_[a-zA-Z0-9_-]{16,}/g, 'isk_[REDACTED]')
    .replace(/(bearer\s+)[a-zA-Z0-9._~+/=-]+/gi, '$1[REDACTED]')
    .replace(/(["']?api[_-]?key["']?\s*[:=]\s*["']?)[^\s,"'}]+/gi, '$1[REDACTED]')
    .replace(/[^\P{C}\n\r\t]/gu, '')
    .replace(/\r/g, '')
    .slice(0, 16_000);
}

export function buildComfyLogEntries(value: unknown): ComfyLogEntry[] {
  if (!isRecord(value) || !Array.isArray(value.entries)) return [];
  return value.entries
    .slice(-300)
    .filter(isRecord)
    .map((entry) => ({
      timestamp: boundedString(entry.t, 100) ?? null,
      message: sanitizeLogMessage(boundedString(entry.m, 16_000) ?? ''),
    }))
    .filter((entry) => entry.message.length > 0);
}

function workflowNodeLabels(workflow: unknown): Map<string, NodeLabel> {
  const labels = new Map<string, NodeLabel>();
  if (!isRecord(workflow)) return labels;
  for (const [id, value] of Object.entries(workflow)) {
    if (!isRecord(value)) continue;
    const meta = isRecord(value._meta) ? value._meta : undefined;
    labels.set(id, {
      type: boundedString(value.class_type, 200),
      title: boundedString(meta?.title, 200),
    });
  }
  return labels;
}

function queueItems(value: unknown, key: 'queue_running' | 'queue_pending'): unknown[][] {
  if (!isRecord(value) || !Array.isArray(value[key])) return [];
  return value[key].filter(Array.isArray);
}

function findQueueIndex(items: unknown[][], promptId: string): number {
  return items.findIndex((item) => item[1] === promptId);
}

function historyEntry(value: unknown, promptId: string): Record<string, unknown> | null {
  if (!isRecord(value) || !isRecord(value[promptId])) return null;
  return value[promptId];
}

function eventFromMessage(value: unknown, labels: Map<string, NodeLabel>): ComfyRunEvent | null {
  if (!Array.isArray(value) || typeof value[0] !== 'string' || !isRecord(value[1])) return null;
  const [name, data] = value;
  const eventTimestamp = timestamp(data.timestamp);

  if (name === 'execution_start') {
    return { type: 'started', timestamp: eventTimestamp, message: 'Workflow execution started' };
  }
  if (name === 'execution_cached') {
    const count = Array.isArray(data.nodes) ? data.nodes.length : 0;
    return {
      type: 'cached',
      timestamp: eventTimestamp,
      message: `${count} node${count === 1 ? '' : 's'} loaded from cache`,
    };
  }
  if (name === 'execution_success') {
    return { type: 'completed', timestamp: eventTimestamp, message: 'Workflow completed' };
  }
  if (name === 'execution_interrupted') {
    return { type: 'interrupted', timestamp: eventTimestamp, message: 'Workflow was interrupted' };
  }
  if (name !== 'execution_error') return null;

  const nodeId = boundedString(data.node_id, 200);
  const label = nodeId ? labels.get(nodeId) : undefined;
  const nodeType = boundedString(data.node_type, 200) ?? label?.type;
  const nodeTitle = label?.title;
  const exceptionType = boundedString(data.exception_type, 200);
  const detail = boundedString(data.exception_message, 4000)?.trim() || 'Unknown execution error';
  const nodeName = nodeTitle || nodeType || (nodeId ? `node ${nodeId}` : 'workflow');
  const traceback = Array.isArray(data.traceback)
    ? data.traceback
        .filter((line): line is string => typeof line === 'string')
        .slice(0, 30)
        .map((line) => line.slice(0, 4000))
    : undefined;

  // Do not return current_inputs/current_outputs: upload nodes can contain API keys.
  return {
    type: 'failed',
    timestamp: eventTimestamp,
    message: `${nodeName}: ${detail}`,
    nodeId,
    nodeType,
    nodeTitle,
    exceptionType,
    traceback,
  };
}

export function buildComfyRunReport(
  history: unknown,
  queue: unknown,
  promptId: string,
  workflow: unknown
): ComfyRunReport {
  const entry = historyEntry(history, promptId);
  if (entry) {
    const status = isRecord(entry.status) ? entry.status : {};
    const messages = Array.isArray(status.messages) ? status.messages : [];
    const labels = workflowNodeLabels(workflow);
    const events = messages
      .map((message) => eventFromMessage(message, labels))
      .filter((event): event is ComfyRunEvent => event !== null);
    return {
      state: status.status_str === 'error' ? 'failed' : 'completed',
      queuePosition: null,
      events,
    };
  }

  const runningIndex = findQueueIndex(queueItems(queue, 'queue_running'), promptId);
  if (runningIndex >= 0) {
    return {
      state: 'running',
      queuePosition: null,
      events: [{ type: 'started', timestamp: null, message: 'Workflow is running in ComfyUI' }],
    };
  }

  const pendingIndex = findQueueIndex(queueItems(queue, 'queue_pending'), promptId);
  if (pendingIndex >= 0) {
    return {
      state: 'pending',
      queuePosition: pendingIndex + 1,
      events: [
        {
          type: 'queued',
          timestamp: null,
          message: `Waiting in ComfyUI queue (position ${pendingIndex + 1})`,
        },
      ],
    };
  }

  return { state: 'not_found', queuePosition: null, events: [] };
}
