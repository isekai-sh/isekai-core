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
import { uploadsRouter } from './uploads.js';
import { createMockRequest, createMockResponse } from '../test-helpers/express-mock.js';

// Mock dependencies
vi.mock('../db/index.js', () => ({
  prisma: {
    $transaction: vi.fn((work) => work(prisma)),
    deviationFile: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
    },
  },
}));

vi.mock('../lib/upload-service.js', () => ({
  validateFileType: vi.fn(),
  validateFileSize: vi.fn(),
  generateStorageKey: vi.fn(),
  getPublicUrl: vi.fn(),
  getPresignedUploadUrl: vi.fn(),
  getStoredObject: vi.fn(),
  isUploadKeyOf: vi.fn((userId, key) => key.startsWith(`deviations/${userId}/`)),
}));

vi.mock('@isekai/shared/storage', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  claimUpload: vi.fn(),
  deleteFiles: vi.fn(async (_tx, ids) => ids.length),
  reserveUpload: vi.fn(),
}));

vi.mock('../queues/thumbnails.js', () => ({
  queueThumbnailGenerationNonFatal: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../lib/stash-copy.js', () => ({ syncStashItem: vi.fn() }));

vi.mock('../lib/deviation-files.js', () => ({
  lockPostForEdit: vi.fn(),
  lockPostsWithFiles: vi.fn(),
}));

vi.mock('crypto', () => ({
  randomUUID: vi.fn(),
}));

import { prisma } from '../db/index.js';
import {
  validateFileType,
  validateFileSize,
  generateStorageKey,
  getPublicUrl,
  getPresignedUploadUrl,
  getStoredObject,
} from '../lib/upload-service.js';
import { claimUpload, deleteFiles, reserveUpload } from '@isekai/shared/storage';
import { randomUUID } from 'crypto';
import { queueThumbnailGenerationNonFatal } from '../queues/thumbnails.js';
import { lockPostForEdit, lockPostsWithFiles } from '../lib/deviation-files.js';
import { syncStashItem } from '../lib/stash-copy.js';

describe('uploads routes', () => {
  const mockUser = {
    id: 'user-123',
    deviantartId: 'da-123',
    username: 'testuser',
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
    (validateFileType as any).mockReturnValue(true);
    (validateFileSize as any).mockReturnValue(true);
    process.env.R2_BUCKET_NAME = 'test-bucket';
  });

  async function callRoute(method: string, path: string, req: any, res: any) {
    const routes = (uploadsRouter as any).stack;
    const route = routes.find(
      (r: any) => r.route?.path === path && r.route?.methods?.[method.toLowerCase()]
    );
    if (!route) throw new Error(`Route not found: ${method} ${path}`);
    const handler = route.route.stack[route.route.stack.length - 1].handle;
    await handler(req, res);
  }

  describe('POST /presigned', () => {
    it('should generate presigned URL for valid request', async () => {
      const req = createMockRequest({
        user: mockUser,
        body: {
          filename: 'test.jpg',
          contentType: 'image/jpeg',
          fileSize: 1024,
        },
      });
      const res = createMockResponse();

      (validateFileType as any).mockReturnValue(true);
      (validateFileSize as any).mockReturnValue(true);
      (randomUUID as any).mockReturnValue('file-uuid-123');
      (generateStorageKey as any).mockReturnValue('deviations/user-123/test---abc123.jpg');
      (getPresignedUploadUrl as any).mockResolvedValue('https://presigned-url.com');

      await callRoute('POST', '/presigned', req, res);

      expect(validateFileType).toHaveBeenCalledWith('image/jpeg');
      expect(validateFileSize).toHaveBeenCalledWith(1024);
      expect(generateStorageKey).toHaveBeenCalledWith('user-123', 'test.jpg');
      expect(getPresignedUploadUrl).toHaveBeenCalledWith(
        'deviations/user-123/test---abc123.jpg',
        'image/jpeg',
        1024
      );
      expect(reserveUpload).toHaveBeenCalledWith(
        prisma,
        'deviations/user-123/test---abc123.jpg',
        24 * 60 * 60 * 1000
      );
      expect(res.json).toHaveBeenCalledWith({
        uploadUrl: 'https://presigned-url.com',
        fileId: 'file-uuid-123',
        storageKey: 'deviations/user-123/test---abc123.jpg',
      });
    });

    it('should reject when filename is missing', async () => {
      const req = createMockRequest({
        user: mockUser,
        body: {
          contentType: 'image/jpeg',
          fileSize: 1024,
        },
      });
      const res = createMockResponse();

      await expect(callRoute('POST', '/presigned', req, res)).rejects.toThrow(
        'filename, contentType, and fileSize are required'
      );
    });

    it('should reject when contentType is missing', async () => {
      const req = createMockRequest({
        user: mockUser,
        body: {
          filename: 'test.jpg',
          fileSize: 1024,
        },
      });
      const res = createMockResponse();

      await expect(callRoute('POST', '/presigned', req, res)).rejects.toThrow(
        'filename, contentType, and fileSize are required'
      );
    });

    it('should reject when fileSize is missing', async () => {
      const req = createMockRequest({
        user: mockUser,
        body: {
          filename: 'test.jpg',
          contentType: 'image/jpeg',
        },
      });
      const res = createMockResponse();

      await expect(callRoute('POST', '/presigned', req, res)).rejects.toThrow(
        'filename, contentType, and fileSize are required'
      );
    });

    it('should reject invalid file type', async () => {
      const req = createMockRequest({
        user: mockUser,
        body: {
          filename: 'document.pdf',
          contentType: 'application/pdf',
          fileSize: 1024,
        },
      });
      const res = createMockResponse();

      (validateFileType as any).mockReturnValue(false);

      await expect(callRoute('POST', '/presigned', req, res)).rejects.toThrow(
        'Invalid file type. Allowed: JPEG, PNG, GIF, WebP, MP4, WebM, MOV'
      );
    });

    it('should reject file exceeding size limit', async () => {
      const req = createMockRequest({
        user: mockUser,
        body: {
          filename: 'large.jpg',
          contentType: 'image/jpeg',
          fileSize: 100 * 1024 * 1024,
        },
      });
      const res = createMockResponse();

      (validateFileType as any).mockReturnValue(true);
      (validateFileSize as any).mockReturnValue(false);

      await expect(callRoute('POST', '/presigned', req, res)).rejects.toThrow(
        'File size exceeds 50MB limit'
      );
    });
  });

  it.each([
    [{ filename: ['x'], contentType: 'image/png', fileSize: 1 }, 'filename must be text'],
    [{ filename: 'x', contentType: 'image/png', fileSize: 1.5 }, 'whole number'],
  ])('should reject a presigned request with wrong types', async (body, message) => {
    const req = createMockRequest({ user: mockUser, body });
    await expect(callRoute('POST', '/presigned', req, createMockResponse())).rejects.toThrow(
      message
    );
  });

  describe('POST /complete', () => {
    const upload = {
      fileId: 'file-123',
      deviationId: 'deviation-123',
      storageKey: 'deviations/user-123/test---abc123.jpg',
      originalFilename: 'test.jpg',
      mimeType: 'image/jpeg',
      fileSize: 1024,
      width: 1920,
      height: 1080,
      duration: null,
    };
    const complete = async (body: object = upload) => {
      const res = createMockResponse();
      await callRoute('POST', '/complete', createMockRequest({ user: mockUser, body }), res);
      return res;
    };
    const postWith = (sortOrders: number[]) =>
      ({
        id: 'deviation-123',
        files: sortOrders.map((sortOrder) => ({ ...mockDeviationFile, sortOrder })),
      }) as any;

    beforeEach(() => {
      vi.mocked(lockPostForEdit).mockResolvedValue(postWith([]));
      vi.mocked(claimUpload).mockResolvedValue(true);
      vi.mocked(getStoredObject).mockResolvedValue({
        contentLength: 1024,
        contentType: 'image/jpeg',
      });
      (getPublicUrl as any).mockImplementation((key: string) => `https://cdn.example.com/${key}`);
      (prisma.deviationFile.findUnique as any).mockResolvedValue(null);
      (prisma.deviationFile.create as any).mockImplementation(({ data }: any) => data);
    });

    it('should complete upload with all required fields', async () => {
      const res = await complete();

      expect(lockPostForEdit).toHaveBeenCalledWith(prisma, 'deviation-123', 'user-123');
      expect(prisma.deviationFile.create).toHaveBeenCalledWith({
        data: {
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
          thumbnailStatus: 'pending',
          thumbnailVersion: 0,
          thumbnailUpdatedAt: null,
        },
      });
      expect(syncStashItem).toHaveBeenCalledWith(prisma, 'deviation-123');
      expect(queueThumbnailGenerationNonFatal).toHaveBeenCalledWith('file-123');
      expect(res.json).toHaveBeenCalledWith({ success: true });
    });

    it('should place the file after the last one, also after a deletion', async () => {
      vi.mocked(lockPostForEdit).mockResolvedValue(postWith([1, 4]));
      await complete();
      expect(prisma.deviationFile.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ sortOrder: 5 }),
      });
    });

    it('should accept a repeated request without adding the file again', async () => {
      (prisma.deviationFile.findUnique as any).mockResolvedValue(mockDeviationFile);
      const res = await complete();
      expect(res.json).toHaveBeenCalledWith({ success: true });
      expect(getStoredObject).not.toHaveBeenCalled();
      expect(prisma.deviationFile.create).not.toHaveBeenCalled();
    });

    it.each<[string, () => unknown, number, string]>([
      [
        'the post is full',
        () => vi.mocked(lockPostForEdit).mockResolvedValue(postWith(Array.from(Array(100).keys()))),
        400,
        'Maximum 100 files per deviation',
      ],
      [
        'the id belongs to another file',
        () =>
          (prisma.deviationFile.findUnique as any).mockResolvedValue({
            ...mockDeviationFile,
            deviationId: 'other',
          }),
        409,
        'already used',
      ],
      [
        'the upload was used or expired',
        () => vi.mocked(claimUpload).mockResolvedValue(false),
        409,
        'already used or has expired',
      ],
      [
        'the object is missing',
        () => vi.mocked(getStoredObject).mockResolvedValue(null),
        409,
        'did not reach storage',
      ],
      [
        'the object has another size',
        () =>
          vi
            .mocked(getStoredObject)
            .mockResolvedValue({ contentLength: 1, contentType: 'image/jpeg' }),
        409,
        'another size or type',
      ],
      [
        'the object has another type',
        () =>
          vi
            .mocked(getStoredObject)
            .mockResolvedValue({ contentLength: 1024, contentType: 'text/html' }),
        409,
        'another size or type',
      ],
      [
        'storage does not answer',
        () => vi.mocked(getStoredObject).mockRejectedValue(new Error('timeout')),
        503,
        'does not answer',
      ],
      [
        'the type is not allowed',
        () => (validateFileType as any).mockReturnValue(false),
        400,
        'type',
      ],
      [
        'the size is not allowed',
        () => (validateFileSize as any).mockReturnValue(false),
        400,
        '50MB',
      ],
    ])('should refuse when %s', async (_name, arrange, statusCode, message) => {
      vi.spyOn(console, 'error').mockImplementationOnce(() => {});
      arrange();
      await expect(complete()).rejects.toMatchObject({
        statusCode,
        message: expect.stringContaining(message),
      });
      expect(prisma.deviationFile.create).not.toHaveBeenCalled();
    });

    it("should refuse another user's key", async () => {
      await expect(
        complete({ ...upload, storageKey: 'deviations/user-9/a---1.jpg' })
      ).rejects.toMatchObject({ statusCode: 403 });
    });

    it('should reject missing and malformed fields', async () => {
      await expect(complete({ fileId: 'a', deviationId: 'b' })).rejects.toThrow(
        'Missing required fields'
      );
      await expect(complete({ ...upload, width: 'wide' })).rejects.toThrow('Invalid width');
    });
  });

  describe('DELETE /:fileId', () => {
    const remove = async () => {
      const res = createMockResponse();
      const req = createMockRequest({ user: mockUser, params: { fileId: 'file-123' } });
      await callRoute('DELETE', '/:fileId', req, res);
      return res;
    };

    it('should delete file successfully', async () => {
      (prisma.deviationFile.findFirst as any).mockResolvedValue(mockDeviationFile);
      const kept = { ...mockDeviationFile, id: 'file-2' };
      vi.mocked(lockPostsWithFiles).mockResolvedValue([
        { id: 'deviation-123', files: [mockDeviationFile, kept] },
      ] as any);

      const res = await remove();

      expect(prisma.deviationFile.findFirst).toHaveBeenCalledWith({
        where: { id: 'file-123', deviation: { userId: 'user-123' } },
      });
      expect(deleteFiles).toHaveBeenCalledWith(prisma, ['file-123']);
      expect(syncStashItem).toHaveBeenCalledWith(prisma, 'deviation-123', [mockDeviationFile]);
      expect(res.status).toHaveBeenCalledWith(204);
    });

    it('should refuse a file that may already be live', async () => {
      (prisma.deviationFile.findFirst as any).mockResolvedValue(mockDeviationFile);
      vi.mocked(lockPostsWithFiles).mockResolvedValue([
        { id: 'deviation-123', files: [{ ...mockDeviationFile, publishState: 'unknown' }] },
      ] as any);

      await expect(remove()).rejects.toMatchObject({ statusCode: 409 });
      expect(deleteFiles).not.toHaveBeenCalled();
    });

    it("should return 404 for an unknown file or someone else's", async () => {
      (prisma.deviationFile.findFirst as any).mockResolvedValue(null);
      await expect(remove()).rejects.toThrow('File not found');
    });
  });

  describe('POST /batch-delete', () => {
    const removeAll = async (fileIds: unknown) => {
      const res = createMockResponse();
      const req = createMockRequest({ user: mockUser, body: { fileIds } });
      await callRoute('POST', '/batch-delete', req, res);
      return res;
    };
    const owned = (id: string, deviationId: string, userId = 'user-123') => ({
      ...mockDeviationFile,
      id,
      deviationId,
      deviation: { userId },
    });

    it('should batch delete files of several posts', async () => {
      const files = [owned('file-1', 'a'), owned('file-2', 'a'), owned('file-3', 'b')];
      (prisma.deviationFile.findMany as any).mockResolvedValue(files);
      vi.mocked(lockPostsWithFiles).mockResolvedValue([
        { id: 'a', files: files.slice(0, 2) },
        { id: 'b', files: files.slice(2) },
      ] as any);

      const res = await removeAll(['file-1', 'file-2', 'file-3']);

      expect(lockPostsWithFiles).toHaveBeenCalledWith(prisma, ['a', 'b'], 'user-123');
      expect(vi.mocked(deleteFiles).mock.calls.map(([, ids]) => ids)).toEqual([
        ['file-1', 'file-2'],
        ['file-3'],
      ]);
      expect(res.json).toHaveBeenCalledWith({ success: true, deletedCount: 3 });
    });

    it.each([['not-an-array'], [[]]])('should reject %j as fileIds', async (fileIds) => {
      await expect(removeAll(fileIds)).rejects.toThrow('fileIds array is required');
    });

    it('should reject when user does not own all files', async () => {
      (prisma.deviationFile.findMany as any).mockResolvedValue([
        owned('file-1', 'a'),
        owned('file-2', 'b', 'different-user'),
      ]);
      await expect(removeAll(['file-1', 'file-2'])).rejects.toThrow('Unauthorized');
      expect(deleteFiles).not.toHaveBeenCalled();
    });
  });
});
