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
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Request, Response, NextFunction } from 'express';

// Mock Redis client
const mockRedisCall = vi.fn();
const mockGetConnection = vi.fn();

vi.mock('../lib/redis-client.js', () => ({
  RedisClientManager: {
    getConnection: mockGetConnection,
  },
}));

// Mock express-rate-limit
const mockRateLimit = vi.fn((config: any) => {
  // Return middleware that executes config functions for testing
  return async (req: Request, res: Response, next: NextFunction) => {
    // Execute keyGenerator if present
    if (config.keyGenerator) {
      const key = await config.keyGenerator(req);
      (req as any).__rateLimitKey = key;
    }

    // Execute skip if present
    if (config.skip) {
      const shouldSkip = await config.skip(req, res);
      if (shouldSkip) {
        return next();
      }
    }

    // Execute store.sendCommand if present
    if (config.store?.sendCommand) {
      await config.store.sendCommand('GET', 'test-key');
    }

    next();
  };
});

vi.mock('express-rate-limit', () => ({
  default: mockRateLimit,
}));

describe('rate-limit middleware', () => {
  const originalEnv = process.env;

  beforeEach(async () => {
    vi.clearAllMocks();
    process.env = { ...originalEnv };
    delete process.env.DISABLE_RATE_LIMIT;

    mockGetConnection.mockReturnValue({
      call: mockRedisCall,
    });
    mockRedisCall.mockResolvedValue('OK');

    // Reset modules to get fresh rate limiters
    await vi.resetModules();
  });

  it('answers in the shape of every other error (M19)', async () => {
    await import('./rate-limit.js');

    const messages = mockRateLimit.mock.calls.map(([config]) => config.message);
    expect(messages).toHaveLength(4);
    for (const message of messages) {
      expect(message).toEqual({ error: 'Too Many Requests', message: expect.any(String) });
    }
  });

  describe('comfyUIUploadLimiter', () => {
    it('should be configured correctly', async () => {
      const { comfyUIUploadLimiter } = await import('./rate-limit.js');

      expect(comfyUIUploadLimiter).toBeDefined();
      expect(mockRateLimit).toHaveBeenCalledWith(
        expect.objectContaining({
          windowMs: 15 * 60 * 1000,
          message: {
            error: 'Too Many Requests',
            message: 'Upload limit reached for this API key. Try again later.',
          },
        })
      );
    });
  });

  describe('apiKeyCreationLimiter', () => {
    it('should be configured correctly', async () => {
      const { apiKeyCreationLimiter } = await import('./rate-limit.js');

      expect(apiKeyCreationLimiter).toBeDefined();
      expect(mockRateLimit).toHaveBeenCalledWith(
        expect.objectContaining({
          windowMs: 60 * 60 * 1000,
          max: 10,
          message: {
            error: 'Too Many Requests',
            message: 'Too many new API keys. Try again in an hour.',
          },
        })
      );
    });
  });

  describe('limitPosts', () => {
    it('counts posts by account, and says how long to wait', async () => {
      const { limitPosts } = await import('./rate-limit.js');
      const run = vi.fn().mockResolvedValueOnce(0).mockResolvedValueOnce(12_300);
      mockGetConnection.mockReturnValue({ eval: run });

      await limitPosts('artist', 100);
      expect(run).toHaveBeenCalledWith(
        expect.any(String),
        1,
        'limit:posts:artist',
        100,
        600,
        60_000
      );
      await expect(limitPosts('artist', 100)).rejects.toMatchObject({
        statusCode: 429,
        code: 'limit',
        details: { retryAfterSeconds: 13 },
      });
      await limitPosts('artist', 0);
      expect(run).toHaveBeenCalledTimes(2);
    });

    it('can be turned off', async () => {
      process.env.DISABLE_RATE_LIMIT = 'true';
      const { limitPosts } = await import('./rate-limit.js');
      await limitPosts('artist', 1000);
      expect(mockGetConnection).not.toHaveBeenCalled();
    });
  });
});
