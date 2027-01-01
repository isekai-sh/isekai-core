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

// Mock rate limiters
vi.mock('express-rate-limit', () => ({
  default: vi.fn(() => (req: any, res: any, next: any) => next()),
  rateLimit: vi.fn(() => (req: any, res: any, next: any) => next()),
}));

vi.mock('rate-limit-redis', () => ({
  default: vi.fn(),
  RedisStore: vi.fn(),
}));

// Mock dependencies
vi.mock('../db/index.js', () => ({
  Prisma: { DbNull: 'DbNull' },
  prisma: {
    $transaction: vi.fn(),
    user: { findUnique: async () => ({ postingPausedAt: null }) },
    subscriptionQueue: { count: vi.fn().mockResolvedValue(0), updateMany: vi.fn() },
    deviation: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn(),
      count: vi.fn(),
    },
    deviationFile: {
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      findMany: vi.fn(),
      deleteMany: vi.fn(),
      update: vi.fn(),
    },
  },
}));

vi.mock('../lib/deviantart.js', () => ({
  refreshTokenIfNeeded: vi.fn(),
}));

vi.mock('../queues/deviation-publisher.js', () => ({
  scheduleDeviation: vi.fn(),
  publishDeviationNow: vi.fn(),
  cancelScheduledDeviation: vi.fn(),
  deviationPublisherQueue: {
    getJob: vi.fn(),
  },
}));

vi.mock('../queues/storage-cleanup.js', () => ({ queueStorageCleanup: vi.fn() }));

vi.mock('../lib/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../lib/deviation-files.js', () => ({
  lockPostForEdit: vi.fn(),
  serializeDeviationFiles: vi.fn((files) => files ?? []),
}));

vi.mock('@isekai/shared/storage', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  deletePosts: vi.fn(),
}));

// Mock S3
vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: vi.fn(function (this: any) {
    this.send = vi.fn();
  }),
  DeleteObjectCommand: vi.fn(function (this: any, params: any) {
    Object.assign(this, params);
  }),
}));

import { deviationsRouter } from './deviations.js';
import { prisma } from '../db/index.js';
import { refreshTokenIfNeeded } from '../lib/deviantart.js';
import {
  scheduleDeviation,
  publishDeviationNow,
  cancelScheduledDeviation,
  deviationPublisherQueue,
} from '../queues/deviation-publisher.js';
import { deletePosts } from '@isekai/shared/storage';
import { lockPostForEdit } from '../lib/deviation-files.js';

const mockPrisma = vi.mocked(prisma);
const mockRefreshTokenIfNeeded = vi.mocked(refreshTokenIfNeeded);
const mockScheduleDeviation = vi.mocked(scheduleDeviation);
const mockPublishDeviationNow = vi.mocked(publishDeviationNow);
const mockCancelScheduledDeviation = vi.mocked(cancelScheduledDeviation);
const mockDeviationPublisherQueue = vi.mocked(deviationPublisherQueue);

describe('Deviations Routes', () => {
  const mockUser = {
    id: 'user-123',
    daUserId: 'da-user-123',
    daUsername: 'testuser',
  };

  const mockDeviation = {
    id: '00000000-0000-0000-0000-000000000001',
    userId: 'user-123',
    title: 'Test Deviation',
    description: null,
    tags: [],
    categoryPath: null,
    galleryIds: [],
    isMature: false,
    matureLevel: null,
    allowComments: true,
    allowFreeDownload: false,
    isAiGenerated: false,
    noAi: false,
    status: 'draft' as const,
    scheduledAt: null,
    publishedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockRefreshTokenIfNeeded.mockResolvedValue('mock-access-token');
    mockPrisma.deviation.updateMany.mockResolvedValue({ count: 1 });
    (mockPrisma.deviationFile.updateMany as any).mockResolvedValue({ count: 0 });
    (mockPrisma.$transaction as any).mockImplementation((callback: any) => callback(mockPrisma));
    mockPrisma.deviation.findUniqueOrThrow.mockResolvedValue(mockDeviation);
    vi.mocked(deletePosts).mockImplementation(async (_tx, where) => ({
      postIds: [where.id as string],
      files: 1,
    }));

    // Suppress console messages during tests
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  async function callRoute(method: string, path: string, req: any, res: any) {
    const routes = (deviationsRouter as any).stack;
    const route = routes.find((r: any) => {
      if (!r.route?.path) return false;
      if (!r.route.methods?.[method.toLowerCase()]) return false;

      // Exact match for non-param routes
      if (!r.route.path.includes(':')) {
        return r.route.path === path;
      }

      // Param match for routes like /:id
      const pathParts = path.split('/');
      const routeParts = r.route.path.split('/');
      if (pathParts.length !== routeParts.length) return false;

      return routeParts.every((part, i) => part.startsWith(':') || part === pathParts[i]);
    });
    if (!route) throw new Error(`Route not found: ${method} ${path}`);
    const handler = route.route.stack[route.route.stack.length - 1].handle;

    try {
      await handler(req, res);
    } catch (error: any) {
      // Simulate error middleware handling
      console.error('Test error handler caught:', error);
      if (error.statusCode) {
        res.status(error.statusCode);
        res.json({ error: error.message });
      } else if (error.name === 'ZodError') {
        res.status(400);
        res.json({ error: 'Invalid request data' });
      } else {
        res.status(500);
        res.json({ error: 'Internal server error', details: error.message });
      }
    }
  }

  describe('GET /', () => {
    it('should list deviations successfully', async () => {
      mockPrisma.deviation.findMany.mockResolvedValue([mockDeviation]);
      mockPrisma.deviation.count.mockResolvedValue(1);

      const req = {
        user: mockUser,
        query: {},
      };
      const res = {
        json: vi.fn(),
      };

      await callRoute('get', '/', req, res);

      expect(mockPrisma.deviation.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: mockUser.id },
        })
      );
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          deviations: expect.any(Array),
          total: 1,
        })
      );
    });

    it('should handle pagination', async () => {
      mockPrisma.deviation.findMany.mockResolvedValue([]);
      mockPrisma.deviation.count.mockResolvedValue(0);

      const req = {
        user: mockUser,
        query: {
          page: '2',
          limit: '10',
        },
      };
      const res = {
        json: vi.fn(),
      };

      await callRoute('get', '/', req, res);

      expect(mockPrisma.deviation.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          skip: 10,
          take: 10,
        })
      );
    });

    it('filters drafts by explicit curation state without changing ingest provenance', async () => {
      mockPrisma.deviation.findMany.mockResolvedValue([]);
      mockPrisma.deviation.count.mockResolvedValue(0);

      await callRoute(
        'get',
        '/',
        { user: mockUser, query: { status: 'draft', curation: 'uncurated' } },
        { json: vi.fn() }
      );

      expect(mockPrisma.deviation.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            userId: mockUser.id,
            status: 'draft',
            OR: expect.arrayContaining([{ curationStatus: 'uncurated' }]),
          }),
        })
      );
    });
  });

  describe('GET / by status', () => {
    const list = async (status: string) => {
      mockPrisma.deviation.findMany.mockResolvedValue([]);
      mockPrisma.deviation.count.mockResolvedValue(0);
      const res = { json: vi.fn(), status: vi.fn().mockReturnThis() };
      await callRoute('get', '/', { user: mockUser, query: { status } }, res);
      return { code: res.status.mock.calls[0]?.[0] ?? 200 };
    };

    it('lists several statuses together', async () => {
      await list('scheduled,publishing');

      const where = expect.objectContaining({ status: { in: ['scheduled', 'publishing'] } });
      expect(mockPrisma.deviation.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where })
      );
      expect(mockPrisma.deviation.count).toHaveBeenCalledWith({ where });
    });

    it('lists the latest failure first', async () => {
      await list('failed');

      expect(mockPrisma.deviation.findMany.mock.calls[0][0]?.orderBy).toEqual([
        { failedAt: { sort: 'desc', nulls: 'last' } },
        { id: 'desc' },
      ]);
    });

    it('refuses a status that does not exist', async () => {
      expect(await list('scheduled,nope')).toEqual({ code: 400 });
      expect(mockPrisma.deviation.findMany).not.toHaveBeenCalled();
    });
  });

  describe('GET /:id', () => {
    it('should get single deviation successfully', async () => {
      const deviationWithFiles = {
        ...mockDeviation,
        files: [{ id: 'file-1', storageKey: 'test.jpg' }],
      };
      mockPrisma.deviation.findFirst.mockResolvedValue(deviationWithFiles);

      const req = {
        user: mockUser,
        params: { id: mockDeviation.id },
      };
      const res = {
        json: vi.fn(),
        status: vi.fn().mockReturnThis(),
      };

      await callRoute('get', `/${mockDeviation.id}`, req, res);

      expect(mockPrisma.deviation.findFirst).toHaveBeenCalledWith({
        where: { id: mockDeviation.id, userId: mockUser.id },
        include: { files: { include: { variants: true } } },
      });
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          id: mockDeviation.id,
        })
      );
    });

    it('should return 404 when deviation not found', async () => {
      mockPrisma.deviation.findFirst.mockResolvedValue(null);

      const req = {
        user: mockUser,
        params: { id: 'non-existent' },
      };
      const res = {
        json: vi.fn(),
        status: vi.fn().mockReturnThis(),
      };

      await callRoute('get', '/non-existent', req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Deviation not found' });
    });
  });

  describe('POST /', () => {
    it('should create deviation successfully', async () => {
      mockPrisma.deviation.create.mockResolvedValue(mockDeviation);

      const req = {
        user: mockUser,
        body: {
          title: 'New Deviation',
        },
      };
      const res = {
        json: vi.fn(),
        status: vi.fn().mockReturnThis(),
      };

      await callRoute('post', '/', req, res);

      expect(mockPrisma.deviation.create).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          id: expect.any(String),
        })
      );
    });

    it('should validate title (min 1, max 200 chars)', async () => {
      const req = {
        user: mockUser,
        body: {
          title: '', // Empty title
        },
      };
      const res = {
        json: vi.fn(),
        status: vi.fn().mockReturnThis(),
      };

      await callRoute('post', '/', req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          error: 'Invalid request data',
        })
      );
    });
  });

  describe('PATCH /:id', () => {
    it('should update deviation successfully', async () => {
      mockPrisma.deviation.findFirst.mockResolvedValue(mockDeviation);
      mockPrisma.deviation.findUniqueOrThrow.mockResolvedValue({
        ...mockDeviation,
        title: 'Updated Title',
      });

      const req = {
        user: mockUser,
        params: { id: mockDeviation.id },
        body: {
          title: 'Updated Title',
        },
      };
      const res = {
        json: vi.fn(),
        status: vi.fn().mockReturnThis(),
      };

      await callRoute('patch', `/${mockDeviation.id}`, req, res);

      expect(mockPrisma.deviation.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ title: 'Updated Title' }) })
      );
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Updated Title',
        })
      );
    });

    it('should return 404 when deviation not found', async () => {
      mockPrisma.deviation.findFirst.mockResolvedValue(null);

      const req = {
        user: mockUser,
        params: { id: 'non-existent' },
        body: { title: 'Updated' },
      };
      const res = {
        json: vi.fn(),
        status: vi.fn().mockReturnThis(),
      };

      await callRoute('patch', '/non-existent', req, res);

      expect(res.status).toHaveBeenCalledWith(404);
    });

    it('refuses an edit between Publish now and the publisher, which would go out unseen', async () => {
      const post = { ...mockDeviation, status: 'publishing', executionLockId: null };
      mockPrisma.deviation.findFirst.mockResolvedValue(post as any);
      const req = { user: mockUser, params: { id: post.id }, body: { title: 'Updated' } };
      const res = { json: vi.fn(), status: vi.fn().mockReturnThis() };

      await callRoute('patch', `/${post.id}`, req, res);

      expect(res.status).toHaveBeenCalledWith(409);
      expect(mockPrisma.deviation.updateMany).not.toHaveBeenCalled();
    });

    const patchDate = async (status: string) => {
      mockPrisma.deviation.findFirst.mockResolvedValue({ ...mockDeviation, status } as any);
      mockPrisma.deviation.update.mockResolvedValue({ ...mockDeviation, status } as any);
      const req = {
        user: mockUser,
        params: { id: mockDeviation.id },
        body: { scheduledAt: '2030-01-01T10:00:00.000Z' },
      };
      const res = { json: vi.fn(), status: vi.fn().mockReturnThis() };
      await callRoute('patch', `/${mockDeviation.id}`, req, res);
      return res;
    };

    it.each(['draft', 'review', 'failed', 'trashed'])(
      'refuses a date on a %s post, which would block it from being scheduled',
      async (status) => {
        const res = await patchDate(status);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(mockPrisma.deviation.updateMany).not.toHaveBeenCalled();
      }
    );

    it('refuses a new date on a scheduled post and points to reschedule', async () => {
      const res = await patchDate('scheduled');

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: expect.stringContaining('Reschedule') });
      expect(mockPrisma.deviation.updateMany).not.toHaveBeenCalled();
    });
  });

  it.each([
    ['/:id/schedule', 'failed'],
    ['/:id/reschedule', 'scheduled'],
    ['/:id/publish-now', 'failed'],
  ])('%s gives the post all its tries again', async (path, status) => {
    const post = { ...mockDeviation, status, retryCount: 6, files: [{ id: 'file-1' }] };
    mockPrisma.deviation.findFirst.mockResolvedValue(post as any);
    const req = {
      user: mockUser,
      params: { id: mockDeviation.id },
      body: { scheduledAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString() },
    };
    const res = { json: vi.fn(), status: vi.fn().mockReturnThis() };

    await callRoute('post', path.replace(':id', mockDeviation.id), req, res);

    expect(mockPrisma.deviation.updateMany.mock.calls[0][0].data).toMatchObject({ retryCount: 0 });
  });

  describe('when the queue is down', () => {
    const unscheduled = { scheduledAt: null, actualPublishAt: null, jitterSeconds: 0 };
    const schedule = {
      scheduledAt: new Date('2030-01-01T10:00:00Z'),
      actualPublishAt: new Date('2030-01-01T10:01:40Z'),
      jitterSeconds: 100,
    };
    const inTwoHours = () => new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();

    const callWithQueueDown = async (path: string, status: string, body: object = {}) => {
      const post = { ...mockDeviation, ...schedule, status, files: [{ id: 'file-1' }] };
      mockPrisma.deviation.findFirst.mockResolvedValue(post as any);
      mockPrisma.deviation.findMany.mockResolvedValue([post] as any);
      mockScheduleDeviation.mockRejectedValueOnce(new Error('Queue is down'));
      mockPublishDeviationNow.mockRejectedValueOnce(new Error('Queue is down'));
      const req = {
        user: mockUser,
        params: { id: mockDeviation.id },
        body: { deviationIds: [mockDeviation.id], ...body },
      };
      const res = { json: vi.fn(), status: vi.fn().mockReturnThis() };
      await callRoute('post', path.replace(':id', mockDeviation.id), req, res);
    };
    const savedState = () =>
      [...mockPrisma.deviation.updateMany.mock.calls, ...mockPrisma.deviation.update.mock.calls].at(
        -1
      )![0].data;

    afterEach(() => {
      mockScheduleDeviation.mockReset();
      mockPublishDeviationNow.mockReset();
    });

    it.each([
      ['/:id/schedule', 'Failed to schedule: Queue is down'],
      ['/batch-schedule', 'Failed to schedule: Queue is down'],
      ['/batch-publish-now', 'Failed to publish: Queue is down'],
    ])('%s returns a draft without a date', async (path, errorMessage) => {
      await callWithQueueDown(path, 'draft', { scheduledAt: inTwoHours() });

      expect(savedState()).toMatchObject({ status: 'draft', ...unscheduled, errorMessage });
    });

    it.each(['/:id/schedule', '/batch-schedule', '/batch-publish-now'])(
      '%s keeps a failed post failed, so no automation publishes it',
      async (path) => {
        await callWithQueueDown(path, 'failed', { scheduledAt: inTwoHours() });

        expect(savedState()).toMatchObject({ status: 'failed', ...unscheduled });
      }
    );

    it.each(['/:id/publish-now', '/batch-publish-now'])(
      '%s gives a scheduled post its dates back, which recovery still needs',
      async (path) => {
        await callWithQueueDown(path, 'scheduled');

        expect(savedState()).toMatchObject({ status: 'scheduled', ...schedule });
      }
    );

    it.each(['/:id/reschedule', '/batch-reschedule'])(
      '%s keeps the new date, so recovery publishes the post when it is due',
      async (path) => {
        const scheduledAt = inTwoHours();
        await callWithQueueDown(path, 'scheduled', { scheduledAt });

        expect(savedState()).toMatchObject({ scheduledAt: new Date(scheduledAt) });
      }
    );
  });

  describe('DELETE /:id', () => {
    it('should delete deviation successfully', async () => {
      const deviationWithFiles = {
        ...mockDeviation,
        files: [{ id: 'file-1', storageKey: 'test.jpg' }],
      };
      mockPrisma.deviation.findFirst.mockResolvedValue(deviationWithFiles);

      const req = {
        user: mockUser,
        params: { id: mockDeviation.id },
        query: {},
      };
      const res = {
        send: vi.fn(),
        status: vi.fn().mockReturnThis(),
      };

      await callRoute('delete', `/${mockDeviation.id}`, req, res);

      // Only as the draft it was read as, while no worker holds it
      expect(deletePosts).toHaveBeenCalledWith(mockPrisma, {
        id: mockDeviation.id,
        userId: mockUser.id,
        status: 'draft',
        OR: [{ executionLockId: null }, { executionLockedAt: { lt: expect.any(Date) } }],
        files: { none: { publishState: { in: ['started', 'unknown'] } } },
      });
      expect(mockCancelScheduledDeviation).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(204);
    });

    it('deletes a scheduled post even if its job cannot be removed', async () => {
      mockPrisma.deviation.findFirst.mockResolvedValue({
        ...mockDeviation,
        status: 'scheduled',
        files: [],
      } as any);
      mockCancelScheduledDeviation.mockRejectedValueOnce(new Error('Queue is down'));
      const res = { send: vi.fn(), json: vi.fn(), status: vi.fn().mockReturnThis() };

      const req = { user: mockUser, params: { id: mockDeviation.id }, query: {} };
      await callRoute('delete', `/${mockDeviation.id}`, req, res);

      expect(mockCancelScheduledDeviation).toHaveBeenCalledWith(mockDeviation.id);
      expect(res.status).toHaveBeenCalledWith(204);
    });

    it('refuses a post that is being published', async () => {
      mockPrisma.deviation.findFirst.mockResolvedValue({
        ...mockDeviation,
        status: 'scheduled',
        executionLockId: 'worker',
        executionLockedAt: new Date(),
        files: [],
      } as any);
      const res = { send: vi.fn(), json: vi.fn(), status: vi.fn().mockReturnThis() };

      const req = { user: mockUser, params: { id: mockDeviation.id }, query: {} };
      await callRoute('delete', `/${mockDeviation.id}`, req, res);

      expect(res.status).toHaveBeenCalledWith(409);
      expect(deletePosts).not.toHaveBeenCalled();
      expect(mockCancelScheduledDeviation).not.toHaveBeenCalled();
    });

    it('should return 404 when deviation not found', async () => {
      mockPrisma.deviation.findFirst.mockResolvedValue(null);

      const req = {
        user: mockUser,
        params: { id: 'non-existent' },
      };
      const res = {
        json: vi.fn(),
        status: vi.fn().mockReturnThis(),
      };

      await callRoute('delete', '/non-existent', req, res);

      expect(res.status).toHaveBeenCalledWith(404);
    });
  });

  describe('POST /:id/schedule', () => {
    it('should schedule deviation successfully', async () => {
      const scheduledDev = {
        ...mockDeviation,
        status: 'scheduled' as const,
        scheduledAt: new Date(),
      };
      const deviationWithFiles = {
        ...mockDeviation,
        files: [{ id: 'file-1', storageKey: 'test.jpg' }],
      };
      mockPrisma.deviation.findFirst.mockResolvedValue(deviationWithFiles);
      mockPrisma.deviation.findUniqueOrThrow.mockResolvedValue(scheduledDev);
      mockScheduleDeviation.mockResolvedValue(undefined);

      const req = {
        user: mockUser,
        params: { id: mockDeviation.id },
        body: {
          scheduledAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(), // 2 hours
        },
      };
      const res = {
        json: vi.fn(),
        status: vi.fn().mockReturnThis(),
      };

      await callRoute('post', `/${mockDeviation.id}/schedule`, req, res);

      expect(mockScheduleDeviation).toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'scheduled',
        })
      );
    });

    it('should validate scheduledAt is in the future', async () => {
      const deviationWithFiles = {
        ...mockDeviation,
        files: [{ id: 'file-1', storageKey: 'test.jpg' }],
      };
      mockPrisma.deviation.findFirst.mockResolvedValue(deviationWithFiles);

      const req = {
        user: mockUser,
        params: { id: mockDeviation.id },
        body: {
          scheduledAt: new Date(Date.now() - 3600000).toISOString(), // Past date
        },
      };
      const res = {
        json: vi.fn(),
        status: vi.fn().mockReturnThis(),
      };

      await callRoute('post', `/${mockDeviation.id}/schedule`, req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.stringContaining('future'),
        })
      );
    });

    it('does not schedule a draft that Curation changed after validation', async () => {
      mockPrisma.deviation.findFirst.mockResolvedValue({
        ...mockDeviation,
        files: [{ id: 'file-1', storageKey: 'test.jpg' }],
      });
      mockPrisma.deviation.updateMany.mockResolvedValueOnce({ count: 0 });
      const res = { json: vi.fn(), status: vi.fn().mockReturnThis() };

      await callRoute(
        'post',
        `/${mockDeviation.id}/schedule`,
        {
          user: mockUser,
          params: { id: mockDeviation.id },
          body: { scheduledAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString() },
        },
        res
      );

      expect(res.status).toHaveBeenCalledWith(409);
      expect(mockScheduleDeviation).not.toHaveBeenCalled();
      expect(mockPrisma.deviation.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ executionLockId: null }) })
      );
    });
  });

  describe('POST /:id/publish-now', () => {
    it('should publish deviation immediately', async () => {
      const publishedDev = {
        ...mockDeviation,
        status: 'publishing' as const,
      };
      const deviationWithFiles = {
        ...mockDeviation,
        files: [{ id: 'file-1', storageKey: 'test.jpg' }],
      };
      mockPrisma.deviation.findFirst.mockResolvedValue(deviationWithFiles);
      mockPrisma.deviation.findUniqueOrThrow.mockResolvedValue(publishedDev);
      mockPublishDeviationNow.mockResolvedValue(undefined);

      const req = {
        user: mockUser,
        params: { id: mockDeviation.id },
      };
      const res = {
        json: vi.fn(),
        status: vi.fn().mockReturnThis(),
      };

      await callRoute('post', `/${mockDeviation.id}/publish-now`, req, res);

      expect(mockPublishDeviationNow).toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'publishing',
        })
      );
    });

    it('does not queue a draft that Curation changed after validation', async () => {
      mockPrisma.deviation.findFirst.mockResolvedValue({
        ...mockDeviation,
        files: [{ id: 'file-1', storageKey: 'test.jpg' }],
      });
      mockPrisma.deviation.updateMany.mockResolvedValueOnce({ count: 0 });
      const res = { json: vi.fn(), status: vi.fn().mockReturnThis() };

      await callRoute(
        'post',
        `/${mockDeviation.id}/publish-now`,
        { user: mockUser, params: { id: mockDeviation.id } },
        res
      );

      expect(res.status).toHaveBeenCalledWith(409);
      expect(mockPublishDeviationNow).not.toHaveBeenCalled();
      expect(mockPrisma.deviation.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ executionLockId: null }) })
      );
    });
  });

  describe('POST /:id/cancel', () => {
    it('should cancel scheduled deviation', async () => {
      const scheduledDev = {
        ...mockDeviation,
        status: 'scheduled' as const,
        scheduledAt: new Date(),
        files: [{ id: 'file-1', storageKey: 'test.jpg' }],
      };
      const cancelledDev = {
        ...scheduledDev,
        status: 'draft' as const,
        scheduledAt: null,
      };
      mockPrisma.deviation.findFirst.mockResolvedValue(scheduledDev);
      mockPrisma.deviation.findUniqueOrThrow.mockResolvedValue(cancelledDev);
      mockCancelScheduledDeviation.mockResolvedValue(undefined);

      const req = {
        user: mockUser,
        params: { id: mockDeviation.id },
      };
      const res = {
        json: vi.fn(),
        status: vi.fn().mockReturnThis(),
      };

      await callRoute('post', `/${mockDeviation.id}/cancel`, req, res);

      expect(mockCancelScheduledDeviation).toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'draft',
        })
      );
    });
  });

  describe('PATCH /:id/files/reorder', () => {
    const reorder = async (fileIds: unknown) => {
      vi.mocked(lockPostForEdit).mockResolvedValue({
        ...mockDeviation,
        files: ['file-1', 'file-2', 'file-3'].map((id, sortOrder) => ({ id, sortOrder })),
      } as any);
      const req = { user: mockUser, params: { id: mockDeviation.id }, body: { fileIds } };
      const res = { json: vi.fn(), status: vi.fn().mockReturnThis() };
      await callRoute('patch', `/${mockDeviation.id}/files/reorder`, req, res);
      return res;
    };

    it('should reorder files successfully', async () => {
      const res = await reorder(['file-3', 'file-1']);

      expect(res.json).toHaveBeenCalledWith({ success: true });
      expect(mockPrisma.deviationFile.update.mock.calls.map(([args]) => args)).toEqual([
        { where: { id: 'file-3' }, data: { sortOrder: 0 } },
        { where: { id: 'file-1' }, data: { sortOrder: 1 } },
        { where: { id: 'file-2' }, data: { sortOrder: 2 } },
      ]);
    });

    it.each([['not a list'], [['file-1', 'file-1']], [['file-1', 'foreign']]])(
      'refuses %j',
      async (fileIds) => {
        const res = await reorder(fileIds);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(mockPrisma.deviationFile.update).not.toHaveBeenCalled();
      }
    );
  });

  describe('POST /batch-delete', () => {
    it('should batch delete deviations successfully', async () => {
      const draftDeviation = {
        ...mockDeviation,
        files: [{ id: 'file-1', storageKey: 'test.jpg' }],
      };
      mockPrisma.deviation.findMany.mockResolvedValue([draftDeviation]);
      mockPrisma.deviation.deleteMany.mockResolvedValue({ count: 1 });

      const req = {
        user: mockUser,
        body: {
          deviationIds: [mockDeviation.id],
        },
      };
      const res = {
        json: vi.fn(),
        status: vi.fn().mockReturnThis(),
      };

      await callRoute('post', '/batch-delete', req, res);

      expect(deletePosts).toHaveBeenCalledOnce();
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          deletedCount: 1,
        })
      );
    });
  });

  describe('POST /batch-reschedule', () => {
    it('should batch reschedule deviations successfully', async () => {
      const scheduledDev = {
        ...mockDeviation,
        status: 'scheduled' as const,
        scheduledAt: new Date(Date.now() + 2 * 60 * 60 * 1000), // 2 hours
        actualPublishAt: new Date(Date.now() + 3600100),
        files: [{ id: 'file-1', storageKey: 'test.jpg' }],
      };
      mockPrisma.deviation.findMany.mockResolvedValue([scheduledDev]);
      mockPrisma.deviation.findUniqueOrThrow.mockResolvedValue(scheduledDev);
      mockCancelScheduledDeviation.mockResolvedValue(undefined);
      mockScheduleDeviation.mockResolvedValue(undefined);

      const req = {
        user: mockUser,
        body: {
          deviationIds: [mockDeviation.id],
          scheduledAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(), // 2 hours
        },
      };
      const res = {
        json: vi.fn(),
        status: vi.fn().mockReturnThis(),
      };

      await callRoute('post', '/batch-reschedule', req, res);

      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          deviations: expect.arrayContaining([
            expect.objectContaining({
              status: 'scheduled',
            }),
          ]),
          summary: expect.objectContaining({
            total: 1,
            succeeded: 1,
            failed: 0,
          }),
        })
      );
    });
  });

  describe('POST /batch-cancel', () => {
    it('should batch cancel scheduled deviations', async () => {
      const scheduledDev = {
        ...mockDeviation,
        status: 'scheduled' as const,
        scheduledAt: new Date(),
        files: [{ id: 'file-1', storageKey: 'test.jpg' }],
      };
      const cancelledDev = {
        ...scheduledDev,
        status: 'draft' as const,
        scheduledAt: null,
      };
      mockPrisma.deviation.findMany.mockResolvedValue([scheduledDev]);
      mockPrisma.deviation.findUniqueOrThrow.mockResolvedValue(cancelledDev);
      mockCancelScheduledDeviation.mockResolvedValue(undefined);

      const req = {
        user: mockUser,
        body: {
          deviationIds: [mockDeviation.id],
        },
      };
      const res = {
        json: vi.fn(),
        status: vi.fn().mockReturnThis(),
      };

      await callRoute('post', '/batch-cancel', req, res);

      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          deviations: expect.arrayContaining([
            expect.objectContaining({
              status: 'draft',
            }),
          ]),
        })
      );
    });
  });

  describe('POST /batch-schedule', () => {
    it('should batch schedule deviations', async () => {
      const draftWithFiles = {
        ...mockDeviation,
        files: [{ id: 'file-1', storageKey: 'test.jpg' }],
      };
      const futureTime = Date.now() + 2 * 60 * 60 * 1000; // 2 hours
      const scheduledDev = {
        ...mockDeviation,
        status: 'scheduled' as const,
        scheduledAt: new Date(futureTime),
        actualPublishAt: new Date(futureTime + 100),
      };
      mockPrisma.deviation.findMany.mockResolvedValue([draftWithFiles]);
      mockPrisma.deviation.findUniqueOrThrow.mockResolvedValue(scheduledDev);
      mockScheduleDeviation.mockResolvedValue(undefined);

      const req = {
        user: mockUser,
        body: {
          deviationIds: [mockDeviation.id],
          scheduledAt: new Date(futureTime).toISOString(),
        },
      };
      const res = {
        json: vi.fn(),
        status: vi.fn().mockReturnThis(),
      };

      await callRoute('post', '/batch-schedule', req, res);

      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          deviations: expect.arrayContaining([
            expect.objectContaining({
              status: 'scheduled',
            }),
          ]),
          summary: expect.objectContaining({
            total: 1,
            succeeded: 1,
            failed: 0,
          }),
        })
      );
    });

    it('reports a concurrent Curation state change without queueing it', async () => {
      const futureTime = Date.now() + 2 * 60 * 60 * 1000;
      mockPrisma.deviation.findMany.mockResolvedValue([
        { ...mockDeviation, files: [{ id: 'file-1', storageKey: 'test.jpg' }] },
      ]);
      mockPrisma.deviation.updateMany.mockResolvedValueOnce({ count: 0 });
      const res = { json: vi.fn(), status: vi.fn().mockReturnThis() };

      await callRoute(
        'post',
        '/batch-schedule',
        {
          user: mockUser,
          body: {
            deviationIds: [mockDeviation.id],
            scheduledAt: new Date(futureTime).toISOString(),
          },
        },
        res
      );

      expect(mockScheduleDeviation).not.toHaveBeenCalled();
      expect(mockPrisma.deviation.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ executionLockId: null }) })
      );
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ summary: { total: 1, succeeded: 0, failed: 1 } })
      );
    });
  });

  describe('POST /batch-publish-now', () => {
    it('should batch publish deviations immediately', async () => {
      const draftWithFiles = {
        ...mockDeviation,
        files: [{ id: 'file-1', storageKey: 'test.jpg' }],
      };
      const publishingDev = {
        ...mockDeviation,
        status: 'publishing' as const,
      };
      mockPrisma.deviation.findMany.mockResolvedValue([draftWithFiles]);
      mockPrisma.deviation.findUniqueOrThrow.mockResolvedValue(publishingDev);
      mockPublishDeviationNow.mockResolvedValue(undefined);

      const req = {
        user: mockUser,
        body: {
          deviationIds: [mockDeviation.id],
        },
      };
      const res = {
        json: vi.fn(),
        status: vi.fn().mockReturnThis(),
      };

      await callRoute('post', '/batch-publish-now', req, res);

      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          deviations: expect.arrayContaining([
            expect.objectContaining({
              status: 'publishing',
            }),
          ]),
          summary: expect.objectContaining({
            total: 1,
            succeeded: 1,
            failed: 0,
          }),
        })
      );
    });

    it('reports a concurrent Curation state change without publishing it', async () => {
      mockPrisma.deviation.findMany.mockResolvedValue([
        { ...mockDeviation, files: [{ id: 'file-1', storageKey: 'test.jpg' }] },
      ]);
      mockPrisma.deviation.updateMany.mockResolvedValueOnce({ count: 0 });
      const res = { json: vi.fn(), status: vi.fn().mockReturnThis() };

      await callRoute(
        'post',
        '/batch-publish-now',
        { user: mockUser, body: { deviationIds: [mockDeviation.id] } },
        res
      );

      expect(mockPublishDeviationNow).not.toHaveBeenCalled();
      expect(mockPrisma.deviation.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ executionLockId: null }) })
      );
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ summary: { total: 1, succeeded: 0, failed: 1 } })
      );
    });
  });

  describe('publishing now', () => {
    it.each([
      ['/:id/publish-now', 'draft'],
      ['/:id/publish-now', 'failed'],
      ['/:id/publish-now', 'scheduled'],
      ['/batch-publish-now', 'draft'],
      ['/batch-publish-now', 'failed'],
      ['/batch-publish-now', 'scheduled'],
    ])('%s dates a %s post now, so recovery finds it if the job is lost', async (path, status) => {
      const post = { ...mockDeviation, status, files: [{ id: 'file-1' }] };
      mockPrisma.deviation.findFirst.mockResolvedValue(post as any);
      mockPrisma.deviation.findMany.mockResolvedValue([post] as any);
      const before = Date.now();

      await callRoute(
        'post',
        path.replace(':id', post.id),
        { user: mockUser, params: { id: post.id }, body: { deviationIds: [post.id] } },
        { json: vi.fn(), status: vi.fn().mockReturnThis() }
      );

      const { data } = mockPrisma.deviation.updateMany.mock.calls[0][0] as any;
      expect(data.status).toBe('publishing');
      expect(data.scheduledAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(data.actualPublishAt).toEqual(data.scheduledAt);
      expect(mockPublishDeviationNow).toHaveBeenCalledWith(post.id, mockUser.id, undefined);
    });
  });

  describe('POST /:id/reschedule', () => {
    const scheduledAt = () => new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString();
    const reschedule = async (post: object, date: string) => {
      mockPrisma.deviation.findFirst.mockResolvedValue(post as any);
      const res = { json: vi.fn(), status: vi.fn().mockReturnThis() };
      const req = { user: mockUser, params: { id: mockDeviation.id }, body: { scheduledAt: date } };
      await callRoute('post', `/${mockDeviation.id}/reschedule`, req, res);
      return res;
    };
    const scheduled = { ...mockDeviation, status: 'scheduled', uploadMode: 'single', files: [] };

    it('moves the job together with the date', async () => {
      const date = scheduledAt();
      await reschedule(scheduled, date);

      const { where, data } = mockPrisma.deviation.updateMany.mock.calls[0][0] as any;
      expect(where).toMatchObject({ status: 'scheduled', executionLockId: null });
      expect(data.scheduledAt).toEqual(new Date(date));
      expect(mockCancelScheduledDeviation).toHaveBeenCalledWith(mockDeviation.id);
      expect(mockScheduleDeviation).toHaveBeenCalledWith(
        mockDeviation.id,
        mockUser.id,
        data.actualPublishAt,
        'single'
      );
    });

    it('keeps the old date when the old job cannot be removed', async () => {
      mockCancelScheduledDeviation.mockRejectedValueOnce(new Error('Job is locked'));

      const res = await reschedule(scheduled, scheduledAt());

      expect(res.status).toHaveBeenCalledWith(409);
      expect(mockPrisma.deviation.updateMany).not.toHaveBeenCalled();
    });

    it.each([
      ['a post being published', { ...scheduled, executionLockId: 'lock-1' }, 409],
      ['a draft', { ...scheduled, status: 'draft' }, 400],
    ])('refuses %s', async (_name, post, status) => {
      const res = await reschedule(post, scheduledAt());

      expect(res.status).toHaveBeenCalledWith(status);
      expect(mockCancelScheduledDeviation).not.toHaveBeenCalled();
    });

    it.each(['not a date', '2020-01-01T00:00:00Z', '2999-01-01T00:00:00Z'])(
      'refuses the date %s',
      async (date) => {
        const res = await reschedule(scheduled, date);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(mockPrisma.deviation.updateMany).not.toHaveBeenCalled();
      }
    );
  });

  describe('batch routes with one refused post', () => {
    const goodStatus: Record<string, string> = {
      '/batch-cancel': 'scheduled',
      '/batch-reschedule': 'scheduled',
      '/batch-schedule': 'draft',
      '/batch-publish-now': 'draft',
      '/batch-delete': 'draft',
      '/batch-return-to-draft': 'failed',
    };
    const callBatch = async (path: string, posts: object[], ids: string[]) => {
      mockPrisma.deviation.findMany.mockResolvedValue(posts as any);
      const res = { json: vi.fn(), status: vi.fn().mockReturnThis() };
      const scheduledAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
      const req = { user: mockUser, body: { deviationIds: ids, scheduledAt } };
      await callRoute('post', path, req, res);
      expect(res.status).not.toHaveBeenCalled();
      return res.json.mock.calls[0][0];
    };
    const post = (id: string, status: string, extra: object = {}) => ({
      ...mockDeviation,
      id,
      status,
      files: [{ id: `file-${id}` }],
      ...extra,
    });

    it.each(Object.keys(goodStatus))('%s handles the others and reports why', async (path) => {
      const status = goodStatus[path];
      const body = await callBatch(
        path,
        [post('first', status), post('busy', 'publishing'), post('last', status)],
        ['first', 'busy', 'missing', 'last']
      );

      expect(body.summary).toEqual({ total: 4, succeeded: 2, failed: 2 });
      expect(body.errors).toEqual(
        expect.arrayContaining([
          { id: 'busy', error: expect.any(String) },
          { id: 'missing', error: 'Deviation not found' },
        ])
      );
      if (path === '/batch-delete') {
        expect(body).toMatchObject({ success: true, deletedCount: 2 });
        const deleted = vi.mocked(deletePosts).mock.calls.map(([, where]) => where.id);
        expect(deleted).toEqual(['first', 'last']);
      } else {
        expect(body.deviations).toHaveLength(2);
      }
    });

    it('cancels the rest when one post is being published', async () => {
      const body = await callBatch(
        '/batch-cancel',
        [
          post('first', 'scheduled'),
          post('active', 'scheduled', { executionLockId: 'lock-1' }),
          post('last', 'scheduled'),
        ],
        ['first', 'active', 'last']
      );

      const cancelled = mockPrisma.deviation.updateMany.mock.calls.map(([args]: any) => args);
      expect(cancelled.map(({ where }) => where.id)).toEqual(['first', 'last']);
      for (const { data } of cancelled) expect(data).toMatchObject({ status: 'draft' });
      expect(body.errors).toEqual([
        { id: 'active', error: expect.stringContaining('being published') },
      ]);
    });

    it('cancels a post even if its job cannot be removed', async () => {
      mockCancelScheduledDeviation.mockRejectedValueOnce(new Error('Queue is down'));

      const body = await callBatch('/batch-cancel', [post('only', 'scheduled')], ['only']);

      expect(body.summary).toEqual({ total: 1, succeeded: 1, failed: 0 });
      expect(body.errors).toBeUndefined();
    });

    it('deletes drafts and failed posts, but none that may be live', async () => {
      const body = await callBatch(
        '/batch-delete',
        [
          post('draft', 'draft'),
          post('failed', 'failed'),
          post('unsure', 'failed', { files: [{ id: 'file-unsure', publishState: 'unknown' }] }),
          post('waiting', 'scheduled'),
        ],
        ['draft', 'failed', 'unsure', 'waiting']
      );

      expect(body).toMatchObject({ deletedCount: 2, summary: { succeeded: 2, failed: 2 } });
      expect(body.errors).toEqual([
        { id: 'unsure', error: expect.stringContaining('may already be live') },
        { id: 'waiting', error: expect.stringContaining('drafts and failed') },
      ]);
      const deleted = vi.mocked(deletePosts).mock.calls.map(([, where]) => where.id);
      expect(deleted).toEqual(['draft', 'failed']);
    });

    it('reports a post that someone retried in the meantime', async () => {
      vi.mocked(deletePosts).mockResolvedValue({ postIds: [], files: 0 });

      const body = await callBatch('/batch-delete', [post('a', 'failed')], ['a']);

      expect(body.errors).toEqual([{ id: 'a', error: expect.stringContaining('changed') }]);
    });

    it('goes on after a post that cannot be deleted', async () => {
      vi.mocked(deletePosts).mockRejectedValueOnce(new Error('Connection lost'));

      const body = await callBatch(
        '/batch-delete',
        [post('stuck', 'failed'), post('last', 'failed')],
        ['stuck', 'last']
      );

      expect(body).toMatchObject({ deletedCount: 1, errors: [{ id: 'stuck' }] });
    });

    it('handles a post once when its id is sent twice', async () => {
      const body = await callBatch('/batch-cancel', [post('a', 'scheduled')], ['a', 'a']);

      expect(body.summary).toEqual({ total: 1, succeeded: 1, failed: 0 });
    });
  });

  describe('a post that may already be live', () => {
    const uncertain = (status: string, publishState = 'unknown') =>
      ({
        ...mockDeviation,
        status,
        stashItemId: '900',
        executionLockId: null,
        uploadMode: 'single',
        files: [{ id: 'file-1', sortOrder: 0, publishState, stashItemId: '900' }],
      }) as any;
    const call = async (method: string, path: string, body: object = {}, query: object = {}) => {
      const res = { json: vi.fn(), status: vi.fn().mockReturnThis(), send: vi.fn() };
      const req = { user: mockUser, params: { id: mockDeviation.id }, body, query };
      await callRoute(method, path.replace(':id', mockDeviation.id), req, res);
      return { code: res.status.mock.calls[0]?.[0] ?? 200, body: res.json.mock.calls[0]?.[0] };
    };
    const scheduledAt = () => new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();

    it.each([
      ['/:id/schedule', 'draft', 'unknown'],
      ['/:id/schedule', 'failed', 'unknown'],
      ['/:id/reschedule', 'scheduled', 'unknown'],
      ['/:id/publish-now', 'draft', 'unknown'],
      ['/:id/publish-now', 'failed', 'started'],
      ['/:id/publish-now', 'scheduled', 'unknown'],
      ['/:id/return-to-draft', 'failed', 'unknown'],
    ])('is refused by %s as %s post with a file that is %s', async (path, status, state) => {
      mockPrisma.deviation.findFirst.mockResolvedValue(uncertain(status, state));

      const { code, body } = await call('post', path, { scheduledAt: scheduledAt() });

      expect(code).toBe(409);
      expect(body.error).toContain('may already be live');
      expect(mockPrisma.deviation.updateMany).not.toHaveBeenCalled();
      expect(mockScheduleDeviation).not.toHaveBeenCalled();
      expect(mockPublishDeviationNow).not.toHaveBeenCalled();
    });

    it.each([
      ['/batch-schedule', 'failed'],
      ['/batch-reschedule', 'scheduled'],
      ['/batch-publish-now', 'failed'],
      ['/batch-return-to-draft', 'failed'],
    ])('is refused by %s', async (path, status) => {
      mockPrisma.deviation.findMany.mockResolvedValue([uncertain(status)]);

      const { body } = await call('post', path, {
        deviationIds: [mockDeviation.id],
        scheduledAt: scheduledAt(),
      });

      expect(body.errors).toEqual([
        { id: mockDeviation.id, error: expect.stringContaining('may already be live') },
      ]);
      expect(mockScheduleDeviation).not.toHaveBeenCalled();
      expect(mockPublishDeviationNow).not.toHaveBeenCalled();
    });

    it.each(['failed', 'draft', 'scheduled'])(
      'keeps its original when a %s one is deleted without a warning',
      async (status) => {
        mockPrisma.deviation.findFirst.mockResolvedValue(uncertain(status));

        const { code, body } = await call('delete', '/:id');

        expect(code).toBe(409);
        expect(body.error).toContain('original image');
        expect(deletePosts).not.toHaveBeenCalled();
      }
    );

    it('is deleted once the artist was warned', async () => {
      mockPrisma.deviation.findFirst.mockResolvedValue(uncertain('failed'));

      const { code } = await call('delete', '/:id', {}, { mayBeLive: 'true' });

      expect(code).toBe(204);
      expect(deletePosts).toHaveBeenCalledOnce();
      expect(vi.mocked(deletePosts).mock.calls[0][1]).not.toHaveProperty('files');
    });

    it('becomes failed instead of a draft when it is cancelled while being checked', async () => {
      mockPrisma.deviation.findFirst.mockResolvedValue(uncertain('scheduled'));

      await call('post', '/:id/cancel');

      expect(mockPrisma.deviation.updateMany.mock.calls[0][0].data).toMatchObject({
        status: 'failed',
        scheduledAt: null,
      });
    });

    it.each([
      ['unknown', true],
      ['started', true],
      ['failed', false],
      ['published', false],
    ])('is reported as mayBeLive: file %s, %s', async (publishState, mayBeLive) => {
      mockPrisma.deviation.findFirst.mockResolvedValue(uncertain('failed', publishState));

      expect((await call('get', '/:id')).body.mayBeLive).toBe(mayBeLive);
    });
  });

  describe('moving a failed post back to drafts', () => {
    const moveToDraft = async (fields: object) => {
      mockPrisma.deviation.findFirst.mockResolvedValue({
        ...mockDeviation,
        status: 'failed',
        uploadMode: 'single',
        files: [{ id: 'file-1', publishState: 'failed' }],
        ...fields,
      } as any);
      const res = { json: vi.fn(), status: vi.fn().mockReturnThis() };
      const req = { user: mockUser, params: { id: mockDeviation.id } };
      await callRoute('post', `/${mockDeviation.id}/return-to-draft`, req, res);
      return { code: res.status.mock.calls[0]?.[0] ?? 200, body: res.json.mock.calls[0][0] };
    };

    it('clears the failure', async () => {
      expect((await moveToDraft({})).code).toBe(200);

      const { where, data } = mockPrisma.deviation.updateMany.mock.calls[0][0];
      expect(where).toMatchObject({ status: 'failed', executionLockId: null });
      expect(data).toMatchObject({ status: 'draft', scheduledAt: null, errorMessage: null });
    });

    it.each([
      ['a draft', { status: 'draft' }, 400],
      ['a published post', { status: 'published' }, 400],
      ['a post that is live', { files: [{ id: 'file-1', publishState: 'published' }] }, 409],
    ])('refuses %s', async (_name, fields, code) => {
      expect((await moveToDraft(fields)).code).toBe(code);
      expect(mockPrisma.deviation.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('editing after the Sta.sh upload', () => {
    const edit = async (body: object, fields: object = {}) => {
      mockPrisma.deviation.findFirst.mockResolvedValue({
        ...mockDeviation,
        stashItemId: '900',
        executionLockId: null,
        ...fields,
      } as any);
      const res = { json: vi.fn(), status: vi.fn().mockReturnThis() };
      const req = { user: mockUser, params: { id: mockDeviation.id }, body };
      await callRoute('patch', `/${mockDeviation.id}`, req, res);
      return res.status.mock.calls[0]?.[0] ?? 200;
    };

    it.each([{ title: 'New' }, { description: 'New' }, { isMature: true, matureLevel: 'strict' }])(
      'marks the copy as outdated for %j and keeps its id',
      async (body) => {
        expect(await edit(body)).toBe(200);

        expect(mockPrisma.deviationFile.updateMany).toHaveBeenCalledWith({
          where: expect.objectContaining({ deviationId: mockDeviation.id }),
          data: { stashOutdated: true },
        });
        expect(mockPrisma.deviation.updateMany.mock.calls[0][0].data).not.toHaveProperty(
          'stashItemId'
        );
      }
    );

    it.each([{ title: mockDeviation.title }, { tags: ['new'] }])(
      'keeps the copy for %j, which the upload does not contain or already has',
      async (body) => {
        expect(await edit(body)).toBe(200);
        expect(mockPrisma.deviationFile.updateMany).not.toHaveBeenCalled();
      }
    );

    it('refuses an edit while the publisher or the browser works with the copy', async () => {
      expect(await edit({ title: 'New' }, { executionLockId: 'lock' })).toBe(409);

      (mockPrisma.subscriptionQueue.count as any).mockResolvedValueOnce(1);
      expect(await edit({ title: 'New' })).toBe(409);
      expect(mockPrisma.deviation.updateMany).not.toHaveBeenCalled();
    });
  });
});
