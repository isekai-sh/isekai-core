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

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Set environment before imports
process.env.REDIS_URL = 'redis://localhost:6379';
process.env.S3_ACCESS_KEY_ID = 'test-key';
process.env.S3_SECRET_ACCESS_KEY = 'test-secret';
process.env.S3_BUCKET_NAME = 'test-bucket';
process.env.S3_PUBLIC_URL = 'https://cdn.example.com';

// Mock BullMQ
const mockQueueAdd = vi.fn();
const mockWorkerOn = vi.fn();
let workerProcessor: (job: unknown) => Promise<unknown>;

vi.mock('bullmq', () => ({
  Queue: class MockQueue {
    on = vi.fn();
    add = mockQueueAdd;
  },
  Worker: class MockWorker {
    constructor(name: string, processor: (job: unknown) => Promise<unknown>, _options: unknown) {
      workerProcessor = processor;
    }
    on = mockWorkerOn;
  },
}));

// Mock ioredis
vi.mock('ioredis', async () => {
  const RedisMock = (await import('ioredis-mock')).default;
  return { Redis: RedisMock };
});

const mockDeleteFiles = vi.fn();
const mockLockPosts = vi.fn();
vi.mock('@isekai/shared/storage', () => ({
  deleteFiles: mockDeleteFiles,
  lockPosts: mockLockPosts,
}));

// Mock StructuredLogger
const mockLoggerInfo = vi.fn();
const mockLoggerError = vi.fn();
const mockLoggerDebug = vi.fn();

vi.mock('../lib/structured-logger.js', () => ({
  StructuredLogger: {
    createJobLogger: () => ({
      info: mockLoggerInfo,
      error: mockLoggerError,
      debug: mockLoggerDebug,
    }),
  },
}));

// Mock prisma
vi.mock('../db/index.js', async () => {
  const actual = await vi.importActual('../db/index.js');
  return {
    ...actual,
    prisma: {
      $transaction: vi.fn(),
      deviation: { findUnique: vi.fn(), update: vi.fn() },
    },
  };
});

describe('storage-cleanup', () => {
  let prisma: any;
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});

    // Set up environment
    originalEnv = process.env;
    process.env = {
      ...originalEnv,
      REDIS_URL: 'redis://localhost:6379',
      S3_ACCESS_KEY_ID: 'test-key',
      S3_SECRET_ACCESS_KEY: 'test-secret',
      S3_BUCKET_NAME: 'test-bucket',
      S3_PUBLIC_URL: 'https://cdn.example.com',
    };

    // Import mocked prisma
    const db = await import('../db/index.js');
    prisma = db.prisma;
    prisma.$transaction.mockImplementation((work: any) => work(prisma));

    // Import module to initialize queue and worker
    await import('./storage-cleanup.js');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = originalEnv;
  });

  describe('Storage Cleanup Worker Processor', () => {
    it('removes only the files that are live', async () => {
      const live = { publishState: 'published', thumbnailStatus: 'ready' };
      prisma.deviation.findUnique.mockResolvedValueOnce({
        thumbnailKey: null,
        files: [
          { ...live, id: 'file-1', sortOrder: 0, fileSize: 1000, variants: [{ fileSize: 10 }] },
          { ...live, id: 'file-2', sortOrder: 1, fileSize: 2000, variants: [] },
          // Keeps its original and record
          { ...live, id: 'file-3', sortOrder: 2, publishState: 'unknown', variants: [] },
        ],
      });

      const result = await workerProcessor({
        data: { deviationId: 'dev-1', userId: 'user-1' },
        attemptsMade: 0,
      });

      expect(result).toEqual({ filesDeleted: 2, bytesFreed: 3010 });
      expect(mockLockPosts).toHaveBeenCalledWith(prisma, ['dev-1']);
      expect(mockDeleteFiles).toHaveBeenCalledWith(prisma, ['file-1', 'file-2'], undefined);
    });

    it('should log attempt number correctly', async () => {
      const mockJob = {
        data: { deviationId: 'dev-1', userId: 'user-1' },
        attemptsMade: 2, // Third attempt
      };

      prisma.deviation.findUnique.mockResolvedValueOnce({ thumbnailKey: null, files: [] });

      await workerProcessor(mockJob);

      expect(mockLoggerInfo).toHaveBeenCalledWith('Starting storage cleanup job', {
        deviationId: 'dev-1',
        userId: 'user-1',
        attemptNumber: 3,
      });
    });
  });

  describe('queueStorageCleanup', () => {
    it('should queue cleanup job with correct data', async () => {
      mockQueueAdd.mockResolvedValueOnce({ id: 'job-1' });

      const { queueStorageCleanup } = await import('./storage-cleanup.js');
      await queueStorageCleanup('dev-1', 'user-1');

      expect(mockQueueAdd).toHaveBeenCalledWith(
        'cleanup',
        { deviationId: 'dev-1', userId: 'user-1' },
        { jobId: 'storage-cleanup-dev-1' }
      );
    });

    it('should use deviationId in jobId to prevent duplicates', async () => {
      mockQueueAdd.mockResolvedValueOnce({ id: 'job-1' });

      const { queueStorageCleanup } = await import('./storage-cleanup.js');
      await queueStorageCleanup('dev-123', 'user-456');

      const call = mockQueueAdd.mock.calls[0];
      expect(call[2].jobId).toBe('storage-cleanup-dev-123');
    });
  });
});
