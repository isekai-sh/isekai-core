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
  isScheduledNow,
  readComfyHistoryOutcome,
} from './generation-scheduler.js';

describe('calculateInventoryRequest', () => {
  it('tops effective stock up without exceeding run or daily limits', () => {
    expect(calculateInventoryRequest(3, 2, 5, 12, 4, 20)).toBe(4);
    expect(calculateInventoryRequest(3, 2, 5, 12, 10, 2)).toBe(2);
  });

  it('counts pending outputs and does not trigger above the low watermark', () => {
    expect(calculateInventoryRequest(5, 1, 5, 12, 4, 20)).toBe(0);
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
