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

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { reviewRouter } from './review.js';
import { createMockRequest, createMockResponse } from '../test-helpers/express-mock.js';

// Mock dependencies
vi.mock('../db/index.js', () => ({
  prisma: {
    $transaction: vi.fn((work) => work(prisma)),
    deviation: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      count: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      updateManyAndReturn: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
}));

vi.mock('../lib/deviation-files.js', () => ({
  serializeDeviationFiles: vi.fn((files) => files ?? []),
}));

vi.mock('@isekai/shared/storage', () => ({ deletePosts: vi.fn(), THUMBNAIL_VERSION: 1 }));
vi.mock('../lib/env.js', () => ({ env: { DRAFT_TRASH_RETENTION_DAYS: 7 } }));

import { prisma } from '../db/index.js';
import { deletePosts } from '@isekai/shared/storage';

describe('review routes', () => {
  const mockUser = {
    id: 'user-123',
    deviantartId: 'da-123',
    username: 'testuser',
  };

  const mockDeviation = {
    id: 'deviation-123',
    userId: 'user-123',
    status: 'review',
    title: 'Test Deviation',
    description: 'Test description',
    tags: ['art'],
    isMature: false,
    matureLevel: null,
    isAiGenerated: false,
    uploadMode: 'single',
    scheduledAt: null,
    actualPublishAt: null,
    publishedAt: null,
    lastRetryAt: null,
    createdAt: new Date('2024-01-01T00:00:00Z'),
    updatedAt: new Date('2024-01-01T00:00:00Z'),
  };

  const mockDeviationFile = {
    id: 'file-123',
    deviationId: 'deviation-123',
    originalFilename: 'test.jpg',
    storageKey: 'deviations/user-123/test---abc123.jpg',
    storageUrl: 'https://cdn.example.com/deviations/user-123/test---abc123.jpg',
    mimeType: 'image/jpeg',
    fileSize: 1024,
    width: 1920,
    height: 1080,
    duration: null,
    sortOrder: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.R2_BUCKET_NAME = 'test-bucket';
  });

  async function callRoute(method: string, path: string, req: any, res: any) {
    const routes = (reviewRouter as any).stack;
    const route = routes.find(
      (r: any) => r.route?.path === path && r.route?.methods?.[method.toLowerCase()]
    );
    if (!route) throw new Error(`Route not found: ${method} ${path}`);
    const handler = route.route.stack[route.route.stack.length - 1].handle;
    await handler(req, res);
  }

  describe('GET /', () => {
    it('should list review deviations with default pagination', async () => {
      const req = createMockRequest({
        user: mockUser,
        query: {},
      });
      const res = createMockResponse();

      (prisma.deviation.findMany as any).mockResolvedValue([
        { ...mockDeviation, files: [mockDeviationFile] },
      ]);
      (prisma.deviation.count as any).mockResolvedValue(1);

      await callRoute('GET', '/', req, res);

      expect(prisma.deviation.findMany).toHaveBeenCalledWith({
        where: {
          userId: 'user-123',
          status: 'review',
        },
        orderBy: { createdAt: 'desc' },
        take: 20,
        skip: 0,
        include: { files: { include: { variants: true } } },
      });
      expect(prisma.deviation.count).toHaveBeenCalledWith({
        where: {
          userId: 'user-123',
          status: 'review',
        },
      });
      expect(res.json).toHaveBeenCalledWith({
        deviations: [
          expect.objectContaining({
            id: 'deviation-123',
            files: [mockDeviationFile],
            createdAt: '2024-01-01T00:00:00.000Z',
            updatedAt: '2024-01-01T00:00:00.000Z',
          }),
        ],
        total: 1,
      });
    });

    it('should list with custom pagination', async () => {
      const req = createMockRequest({
        user: mockUser,
        query: { page: '2', limit: '10' },
      });
      const res = createMockResponse();

      (prisma.deviation.findMany as any).mockResolvedValue([]);
      (prisma.deviation.count as any).mockResolvedValue(15);

      await callRoute('GET', '/', req, res);

      expect(prisma.deviation.findMany).toHaveBeenCalledWith({
        where: expect.any(Object),
        orderBy: expect.any(Object),
        take: 10,
        skip: 10,
        include: expect.any(Object),
      });
      expect(res.json).toHaveBeenCalledWith({
        deviations: [],
        total: 15,
      });
    });

    it('should transform date fields to ISO strings', async () => {
      const req = createMockRequest({
        user: mockUser,
        query: {},
      });
      const res = createMockResponse();

      const deviationWithDates = {
        ...mockDeviation,
        files: [],
        scheduledAt: new Date('2024-01-15T10:00:00Z'),
        actualPublishAt: new Date('2024-01-15T11:00:00Z'),
        publishedAt: new Date('2024-01-15T12:00:00Z'),
        lastRetryAt: new Date('2024-01-15T13:00:00Z'),
      };

      (prisma.deviation.findMany as any).mockResolvedValue([deviationWithDates]);
      (prisma.deviation.count as any).mockResolvedValue(1);

      await callRoute('GET', '/', req, res);

      expect(res.json).toHaveBeenCalledWith({
        deviations: [
          expect.objectContaining({
            scheduledAt: '2024-01-15T10:00:00.000Z',
            actualPublishAt: '2024-01-15T11:00:00.000Z',
            publishedAt: '2024-01-15T12:00:00.000Z',
            lastRetryAt: '2024-01-15T13:00:00.000Z',
          }),
        ],
        total: 1,
      });
    });

    it('should handle null date fields', async () => {
      const req = createMockRequest({
        user: mockUser,
        query: {},
      });
      const res = createMockResponse();

      (prisma.deviation.findMany as any).mockResolvedValue([{ ...mockDeviation, files: [] }]);
      (prisma.deviation.count as any).mockResolvedValue(1);

      await callRoute('GET', '/', req, res);

      expect(res.json).toHaveBeenCalledWith({
        deviations: [
          expect.objectContaining({
            scheduledAt: null,
            actualPublishAt: null,
            publishedAt: null,
            lastRetryAt: null,
          }),
        ],
        total: 1,
      });
    });

    it('should handle empty files array', async () => {
      const req = createMockRequest({
        user: mockUser,
        query: {},
      });
      const res = createMockResponse();

      (prisma.deviation.findMany as any).mockResolvedValue([{ ...mockDeviation, files: null }]);
      (prisma.deviation.count as any).mockResolvedValue(1);

      await callRoute('GET', '/', req, res);

      expect(res.json).toHaveBeenCalledWith({
        deviations: [
          expect.objectContaining({
            files: [],
          }),
        ],
        total: 1,
      });
    });
  });

  describe('POST /:id/approve', () => {
    it('should approve deviation and move to draft', async () => {
      const req = createMockRequest({
        user: mockUser,
        params: { id: 'deviation-123' },
      });
      const res = createMockResponse();

      (prisma.deviation.updateManyAndReturn as any).mockResolvedValue([{ id: 'deviation-123' }]);
      (prisma.deviation.findUniqueOrThrow as any).mockResolvedValue({
        ...mockDeviation,
        status: 'draft',
      });

      await callRoute('POST', '/:id/approve', req, res);

      expect(prisma.deviation.updateManyAndReturn).toHaveBeenCalledWith({
        where: { id: { in: ['deviation-123'] }, userId: 'user-123', status: 'review' },
        select: { id: true },
        data: {
          status: 'draft',
          curationStatus: 'curated',
          curatedAt: expect.any(Date),
          updatedAt: expect.any(Date),
        },
      });
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'deviation-123',
          status: 'draft',
        })
      );
    });

    it('should return 404 when deviation not found', async () => {
      const req = createMockRequest({
        user: mockUser,
        params: { id: 'nonexistent' },
      });
      const res = createMockResponse();

      (prisma.deviation.updateManyAndReturn as any).mockResolvedValue([]);

      await expect(callRoute('POST', '/:id/approve', req, res)).rejects.toThrow(
        'Review deviation not found'
      );
    });

    it('should return 404 when user does not own deviation', async () => {
      const req = createMockRequest({
        user: mockUser,
        params: { id: 'deviation-123' },
      });
      const res = createMockResponse();

      (prisma.deviation.updateManyAndReturn as any).mockResolvedValue([]);

      await expect(callRoute('POST', '/:id/approve', req, res)).rejects.toThrow(
        'Review deviation not found'
      );
    });

    it('should transform dates in response', async () => {
      const req = createMockRequest({
        user: mockUser,
        params: { id: 'deviation-123' },
      });
      const res = createMockResponse();

      (prisma.deviation.updateManyAndReturn as any).mockResolvedValue([{ id: 'deviation-123' }]);
      (prisma.deviation.findUniqueOrThrow as any).mockResolvedValue({
        ...mockDeviation,
        status: 'draft',
        scheduledAt: new Date('2024-01-15T10:00:00Z'),
      });

      await callRoute('POST', '/:id/approve', req, res);

      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          scheduledAt: '2024-01-15T10:00:00.000Z',
          createdAt: '2024-01-01T00:00:00.000Z',
          updatedAt: '2024-01-01T00:00:00.000Z',
        })
      );
    });
  });

  describe('POST /:id/reject', () => {
    const reject = async () => {
      const req = createMockRequest({ user: mockUser, params: { id: 'deviation-123' } });
      const res = createMockResponse();
      await callRoute('POST', '/:id/reject', req, res);
      return res;
    };

    it('should delete the deviation only while it is in review', async () => {
      vi.mocked(deletePosts).mockResolvedValue({ postIds: ['deviation-123'], files: 1 });

      const res = await reject();

      expect(deletePosts).toHaveBeenCalledWith(prisma, {
        id: 'deviation-123',
        userId: 'user-123',
        status: 'review',
      });
      expect(res.status).toHaveBeenCalledWith(204);
    });

    it('should return 404 when deviation not found', async () => {
      vi.mocked(deletePosts).mockResolvedValue({ postIds: [], files: 0 });
      await expect(reject()).rejects.toThrow('Review deviation not found');
    });
  });

  describe('POST /batch-approve', () => {
    it('should batch approve multiple deviations', async () => {
      const deviationIds = ['deviation-1', 'deviation-2', 'deviation-3'];
      const req = createMockRequest({
        user: mockUser,
        body: { deviationIds },
      });
      const res = createMockResponse();

      const reviewDeviations = deviationIds.map((id) => ({
        ...mockDeviation,
        id,
      }));

      (prisma.deviation.findMany as any).mockResolvedValue(reviewDeviations);
      (prisma.deviation.updateMany as any).mockResolvedValue({ count: 3 });

      await callRoute('POST', '/batch-approve', req, res);

      expect(prisma.deviation.findMany).toHaveBeenCalledWith({
        where: {
          id: { in: deviationIds },
          userId: 'user-123',
          status: 'review',
        },
      });
      expect(prisma.deviation.updateMany).toHaveBeenCalledWith({
        where: { id: { in: deviationIds } },
        data: {
          status: 'draft',
          curationStatus: 'curated',
          curatedAt: expect.any(Date),
          updatedAt: expect.any(Date),
        },
      });
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        approvedCount: 3,
      });
    });

    it('should reject when deviationIds is not an array', async () => {
      const req = createMockRequest({
        user: mockUser,
        body: { deviationIds: 'not-an-array' },
      });
      const res = createMockResponse();

      await expect(callRoute('POST', '/batch-approve', req, res)).rejects.toThrow(
        'deviationIds array is required'
      );
    });

    it('should reject when deviationIds is empty', async () => {
      const req = createMockRequest({
        user: mockUser,
        body: { deviationIds: [] },
      });
      const res = createMockResponse();

      await expect(callRoute('POST', '/batch-approve', req, res)).rejects.toThrow(
        'deviationIds array is required'
      );
    });

    it('should reject when not all deviations are found or owned', async () => {
      const deviationIds = ['deviation-1', 'deviation-2', 'deviation-3'];
      const req = createMockRequest({
        user: mockUser,
        body: { deviationIds },
      });
      const res = createMockResponse();

      (prisma.deviation.findMany as any).mockResolvedValue([
        { ...mockDeviation, id: 'deviation-1' },
        { ...mockDeviation, id: 'deviation-2' },
      ]);

      await expect(callRoute('POST', '/batch-approve', req, res)).rejects.toThrow(
        'Can only approve review deviations you own'
      );
    });
  });

  describe('POST /batch-reject', () => {
    it('should batch reject multiple deviations', async () => {
      const deviationIds = ['deviation-1', 'deviation-2'];
      const req = createMockRequest({ user: mockUser, body: { deviationIds } });
      const res = createMockResponse();
      vi.mocked(deletePosts).mockResolvedValue({ postIds: deviationIds, files: 2 });

      await callRoute('POST', '/batch-reject', req, res);

      expect(deletePosts).toHaveBeenCalledWith(prisma, {
        id: { in: deviationIds },
        userId: 'user-123',
        status: 'review',
      });
      expect(res.json).toHaveBeenCalledWith({ success: true, rejectedCount: 2 });
    });

    it('should reject when deviationIds is not an array', async () => {
      const req = createMockRequest({
        user: mockUser,
        body: { deviationIds: 'not-an-array' },
      });
      const res = createMockResponse();

      await expect(callRoute('POST', '/batch-reject', req, res)).rejects.toThrow(
        'deviationIds array is required'
      );
    });

    it('should reject when deviationIds is empty', async () => {
      const req = createMockRequest({
        user: mockUser,
        body: { deviationIds: [] },
      });
      const res = createMockResponse();

      await expect(callRoute('POST', '/batch-reject', req, res)).rejects.toThrow(
        'deviationIds array is required'
      );
    });

    it('should reject when not all deviations are found or owned', async () => {
      const deviationIds = ['deviation-1', 'deviation-2'];
      const req = createMockRequest({
        user: mockUser,
        body: { deviationIds },
      });
      const res = createMockResponse();

      vi.mocked(deletePosts).mockResolvedValue({ postIds: ['deviation-1'], files: 1 });

      await expect(callRoute('POST', '/batch-reject', req, res)).rejects.toThrow(
        'Can only reject review deviations you own'
      );
    });
  });
});
