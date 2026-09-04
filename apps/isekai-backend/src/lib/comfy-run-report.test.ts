/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { describe, expect, it } from 'vitest';
import { buildComfyLogEntries, buildComfyRunReport } from './comfy-run-report.js';

const promptId = '11111111-1111-4111-8111-111111111111';
const workflow = {
  '8': { class_type: 'IsekaiUpload', _meta: { title: 'Lucky upload' }, inputs: {} },
};

describe('buildComfyRunReport', () => {
  it('reports a pending prompt and its queue position', () => {
    const report = buildComfyRunReport(
      {},
      {
        queue_running: [],
        queue_pending: [
          [1, 'other'],
          [2, promptId],
        ],
      },
      promptId,
      workflow
    );

    expect(report).toMatchObject({ state: 'pending', queuePosition: 2 });
    expect(report.events[0].message).toContain('position 2');
  });

  it('reports an active prompt', () => {
    const report = buildComfyRunReport(
      {},
      { queue_running: [[1, promptId]], queue_pending: [] },
      promptId,
      workflow
    );

    expect(report).toMatchObject({ state: 'running', queuePosition: null });
  });

  it('returns useful errors without exposing node inputs', () => {
    const report = buildComfyRunReport(
      {
        [promptId]: {
          status: {
            status_str: 'error',
            messages: [
              ['execution_start', { timestamp: 1_000 }],
              [
                'execution_error',
                {
                  timestamp: 2_000,
                  node_id: '8',
                  node_type: 'IsekaiUpload',
                  exception_type: 'TypeError',
                  exception_message: 'Upload failed',
                  traceback: ['trace line'],
                  current_inputs: { api_key: ['secret-key'] },
                },
              ],
            ],
          },
        },
      },
      { queue_running: [], queue_pending: [] },
      promptId,
      workflow
    );

    expect(report.state).toBe('failed');
    expect(report.events[1]).toMatchObject({
      nodeId: '8',
      nodeType: 'IsekaiUpload',
      nodeTitle: 'Lucky upload',
      exceptionType: 'TypeError',
      message: 'Lucky upload: Upload failed',
      traceback: ['trace line'],
    });
    expect(JSON.stringify(report)).not.toContain('secret-key');
  });

  it('reports successful execution events', () => {
    const report = buildComfyRunReport(
      {
        [promptId]: {
          status: {
            status_str: 'success',
            completed: true,
            messages: [
              ['execution_start', { timestamp: 1_000 }],
              ['execution_cached', { timestamp: 1_500, nodes: ['1', '2'] }],
              ['execution_success', { timestamp: 2_000 }],
            ],
          },
        },
      },
      { queue_running: [], queue_pending: [] },
      promptId,
      workflow
    );

    expect(report.state).toBe('completed');
    expect(report.events.map((event) => event.type)).toEqual(['started', 'cached', 'completed']);
  });
});

describe('buildComfyLogEntries', () => {
  it('returns clean terminal output without API credentials', () => {
    const entries = buildComfyLogEntries({
      entries: [
        { t: '2026-09-04T16:00:00', m: '\u001b[32mLoading model\u001b[0m\n' },
        { t: '2026-09-04T16:00:01', m: 'api_key=isk_abcdefghijklmnopqrstuvwxyz123456\n' },
        { t: '2026-09-04T16:00:02', m: 'Authorization: Bearer secret-token\n' },
      ],
    });

    expect(entries[0].message).toBe('Loading model\n');
    expect(JSON.stringify(entries)).not.toContain('abcdefghijklmnopqrstuvwxyz');
    expect(JSON.stringify(entries)).not.toContain('secret-token');
    expect(entries[1].message).toContain('[REDACTED]');
  });
});
