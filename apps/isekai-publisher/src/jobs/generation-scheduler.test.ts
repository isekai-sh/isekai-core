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

import { describe, expect, it, vi } from 'vitest';

vi.mock('../db/index.js', () => ({ prisma: {} }));
vi.mock('../queues/generation.js', () => ({ queueGenerationRun: vi.fn() }));

import {
  calculateInventoryRequest,
  isInventoryCheckDue,
  isScheduledNow,
  readComfyHistoryOutcome,
} from './generation-scheduler.js';

describe('calculateInventoryRequest', () => {
  it('requests the configured quantity when drafts are below the threshold', () => {
    expect(calculateInventoryRequest(39, 0, 100, 100)).toBe(100);
  });

  it('does not trigger at or above the draft threshold', () => {
    expect(calculateInventoryRequest(100, 0, 100, 100)).toBe(0);
    expect(calculateInventoryRequest(101, 0, 100, 100)).toBe(0);
  });

  it('leaves an active generator run alone', () => {
    expect(calculateInventoryRequest(39, 1, 100, 100)).toBe(0);
  });
});

describe('isInventoryCheckDue', () => {
  it('evaluates immediately, then waits for the configured interval', () => {
    const now = new Date('2026-09-04T10:10:00.000Z');
    expect(isInventoryCheckDue(5, now, null)).toBe(true);
    expect(isInventoryCheckDue(5, now, new Date('2026-09-04T10:06:00.000Z'))).toBe(false);
    expect(isInventoryCheckDue(5, now, new Date('2026-09-04T10:05:00.000Z'))).toBe(true);
  });
});

describe('isScheduledNow', () => {
  it('matches the configured local time and runs only once per local day', () => {
    const now = new Date('2026-09-04T02:01:00.000Z'); // 09:01 Asia/Jakarta, Friday
    expect(isScheduledNow('09:00', ['friday'], 'Asia/Jakarta', now, null)).toBe(true);
    expect(
      isScheduledNow('09:00', ['friday'], 'Asia/Jakarta', now, new Date('2026-09-04T01:00:00.000Z'))
    ).toBe(false);
  });

  it('does not match a different configured day', () => {
    expect(
      isScheduledNow(
        '09:00',
        ['monday'],
        'Asia/Jakarta',
        new Date('2026-09-04T02:01:00.000Z'),
        null
      )
    ).toBe(false);
  });
});

describe('readComfyHistoryOutcome', () => {
  it('recognizes a completed multi-output workflow', () => {
    expect(
      readComfyHistoryOutcome(
        {
          'prompt-1': {
            status: { status_str: 'success', completed: true, messages: [] },
          },
        },
        'prompt-1'
      )
    ).toEqual({ status: 'completed' });
  });

  it('returns the ComfyUI execution error', () => {
    expect(
      readComfyHistoryOutcome(
        {
          'prompt-1': {
            status: {
              status_str: 'error',
              completed: false,
              messages: [
                ['execution_error', { exception_message: 'Upload failed for the second account' }],
              ],
            },
          },
        },
        'prompt-1'
      )
    ).toEqual({ status: 'failed', errorMessage: 'Upload failed for the second account' });
  });

  it('keeps waiting while ComfyUI has no history entry', () => {
    expect(readComfyHistoryOutcome({}, 'prompt-1')).toBeNull();
  });
});
