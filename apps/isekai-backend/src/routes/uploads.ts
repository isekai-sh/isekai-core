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

import { Router } from 'express';
import { randomUUID } from 'crypto';
import { z } from 'zod';
import { prisma } from '../db/index.js';
import type { DeviationFile, Prisma } from '../db/index.js';
import { MAY_BE_LIVE_MESSAGE, mayBeLive } from '@isekai/shared';
import { AppError } from '../middleware/error.js';
import {
  validateFileType,
  validateFileSize,
  generateStorageKey,
  getPublicUrl,
  getPresignedUploadUrl,
  getStoredObject,
  isUploadKeyOf,
} from '../lib/upload-service.js';
import {
  claimUpload,
  deleteFiles,
  isThumbnailMimeType,
  reserveUpload,
  THUMBNAIL_VERSION,
} from '@isekai/shared/storage';
import { queueThumbnailGenerationNonFatal } from '../queues/thumbnails.js';
import { lockPostForEdit, lockPostsWithFiles } from '../lib/deviation-files.js';
import { syncStashItem } from '../lib/stash-copy.js';

const router = Router();

const MAX_FILES_PER_POST = 100;

/** An upload that is not attached to a post within this time is deleted. */
const UPLOAD_HOLD_MS = 24 * 60 * 60 * 1000;

const INVALID_TYPE = 'Invalid file type. Allowed: JPEG, PNG, GIF, WebP, MP4, WebM, MOV';
const INVALID_SIZE = 'File size exceeds 50MB limit';

/** Without the file, its post would look safe to publish again. */
function assertNotMaybeLive(files: Pick<DeviationFile, 'publishState'>[]) {
  if (mayBeLive(files)) throw new AppError(409, MAY_BE_LIVE_MESSAGE);
}

// Get presigned URL for upload
router.post('/presigned', async (req, res) => {
  const user = req.user!;
  const { filename, contentType, fileSize } = req.body;

  if (!filename || !contentType || !fileSize) {
    throw new AppError(400, 'filename, contentType, and fileSize are required');
  }
  if (typeof filename !== 'string') {
    throw new AppError(400, 'filename must be text');
  }

  // Validate file type
  if (!validateFileType(contentType)) {
    throw new AppError(400, INVALID_TYPE);
  }

  // Validate file size
  if (!Number.isInteger(fileSize)) {
    throw new AppError(400, 'fileSize must be a whole number of bytes');
  }
  if (!validateFileSize(fileSize)) {
    throw new AppError(400, INVALID_SIZE);
  }

  const fileId = randomUUID();
  const storageKey = generateStorageKey(user.id, filename);

  const uploadUrl = await getPresignedUploadUrl(storageKey, contentType, fileSize);
  await reserveUpload(prisma, storageKey, UPLOAD_HOLD_MS);

  res.json({
    uploadUrl,
    fileId,
    storageKey,
  });
});

const mediaNumber = z
  .number()
  .nonnegative()
  .nullish()
  .transform((value) => (value == null ? value : Math.round(value)));

const completeSchema = z.object({
  fileId: z.string().max(100),
  deviationId: z.string(),
  storageKey: z.string(),
  originalFilename: z.string(),
  mimeType: z.string(),
  fileSize: z.number().int(),
  width: mediaNumber,
  height: mediaNumber,
  duration: mediaNumber,
});

/** The object has to be in storage, with the size and type the client says it has. */
async function assertUploaded(storageKey: string, mimeType: string, fileSize: number) {
  let object: Awaited<ReturnType<typeof getStoredObject>>;
  try {
    object = await getStoredObject(storageKey);
  } catch (error) {
    console.error(`[Uploads] Could not check ${storageKey}:`, error);
    throw new AppError(503, 'File storage does not answer right now. Try again in a moment.');
  }
  if (!object) {
    throw new AppError(409, 'This file did not reach storage. Upload it again.');
  }
  const storedType = object.contentType?.split(';')[0].trim().toLowerCase();
  if (object.contentLength !== fileSize || storedType !== mimeType) {
    throw new AppError(409, 'The uploaded file has another size or type. Upload it again.');
  }
}

// Complete upload (link file to deviation). A repeated request for the same file succeeds
// without adding it again.
router.post('/complete', async (req, res) => {
  const user = req.user!;
  const { fileId, deviationId, storageKey, originalFilename, mimeType, fileSize } = req.body;
  if (!fileId || !deviationId || !storageKey || !originalFilename || !mimeType || !fileSize) {
    throw new AppError(400, 'Missing required fields');
  }
  const parsed = completeSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new AppError(400, `Invalid ${parsed.error.issues[0].path.join('.')}`);
  }
  const upload = parsed.data;

  if (!validateFileType(upload.mimeType)) throw new AppError(400, INVALID_TYPE);
  if (!validateFileSize(upload.fileSize)) throw new AppError(400, INVALID_SIZE);
  if (!isUploadKeyOf(user.id, upload.storageKey)) {
    throw new AppError(403, 'This file is not one of your uploads');
  }

  const isAttached = (file: DeviationFile | null) =>
    file?.deviationId === upload.deviationId && file.storageKey === upload.storageKey;

  // Outside the transaction, as storage can be slow. The object cannot disappear in between:
  // it is only deleted after the claim below has become impossible.
  const existing = await prisma.deviationFile.findUnique({ where: { id: upload.fileId } });
  if (!isAttached(existing)) {
    await assertUploaded(upload.storageKey, upload.mimeType, upload.fileSize);
  }

  const thumbnailable = isThumbnailMimeType(upload.mimeType);
  const createdFile = await prisma.$transaction(async (tx) => {
    const post = await lockPostForEdit(tx, upload.deviationId, user.id);

    const saved = await tx.deviationFile.findUnique({ where: { id: upload.fileId } });
    if (isAttached(saved)) return null;
    if (saved) throw new AppError(409, 'This file id is already used');
    if (post.files.length >= MAX_FILES_PER_POST) {
      throw new AppError(400, `Maximum ${MAX_FILES_PER_POST} files per deviation`);
    }
    if (!(await claimUpload(tx, upload.storageKey))) {
      throw new AppError(
        409,
        'This upload was already used or has expired. Upload the file again.'
      );
    }

    const file = await tx.deviationFile.create({
      data: {
        id: upload.fileId,
        deviationId: post.id,
        originalFilename: upload.originalFilename,
        storageKey: upload.storageKey,
        storageUrl: getPublicUrl(upload.storageKey),
        mimeType: upload.mimeType,
        fileSize: upload.fileSize,
        width: upload.width,
        height: upload.height,
        duration: upload.duration,
        // Not the number of files: after a deletion that can be taken
        sortOrder: Math.max(-1, ...post.files.map((other) => other.sortOrder)) + 1,
        thumbnailStatus: thumbnailable ? 'pending' : 'skipped',
        thumbnailVersion: thumbnailable ? 0 : THUMBNAIL_VERSION,
        thumbnailUpdatedAt: thumbnailable ? null : new Date(),
      },
    });
    await syncStashItem(tx, post.id);
    return file;
  });

  if (createdFile && thumbnailable) {
    await queueThumbnailGenerationNonFatal(createdFile.id);
  }

  res.json({ success: true });
});

/** Remove files of one or more of the user's posts, or none if one cannot be removed. */
async function deleteOwnFiles(
  tx: Prisma.TransactionClient,
  files: Pick<DeviationFile, 'id' | 'deviationId'>[],
  userId: string
): Promise<number> {
  const ids = new Set(files.map((file) => file.id));
  const postIds = [...new Set(files.map((file) => file.deviationId))];
  let count = 0;
  for (const post of await lockPostsWithFiles(tx, postIds, userId)) {
    const removed = post.files.filter((file) => ids.has(file.id));
    assertNotMaybeLive(removed);
    count += await deleteFiles(
      tx,
      removed.map((file) => file.id)
    );
    await syncStashItem(tx, post.id, removed);
  }
  return count;
}

// Delete file
router.delete('/:fileId', async (req, res) => {
  const { fileId } = req.params;
  const user = req.user!;

  const file = await prisma.deviationFile.findFirst({
    where: { id: fileId, deviation: { userId: user.id } },
  });
  const count = file ? await prisma.$transaction((tx) => deleteOwnFiles(tx, [file], user.id)) : 0;
  if (count === 0) {
    throw new AppError(404, 'File not found');
  }

  res.status(204).send();
});

// Batch delete files
router.post('/batch-delete', async (req, res) => {
  const { fileIds } = req.body;
  const user = req.user!;

  if (!Array.isArray(fileIds) || fileIds.length === 0) {
    throw new AppError(400, 'fileIds array is required');
  }

  const files = await prisma.deviationFile.findMany({
    where: { id: { in: fileIds } },
    include: { deviation: { select: { userId: true } } },
  });

  // Verify ownership
  if (files.some((f) => f.deviation.userId !== user.id)) {
    throw new AppError(403, 'Unauthorized');
  }

  const deletedCount = await prisma.$transaction((tx) => deleteOwnFiles(tx, files, user.id), {
    timeout: 60_000,
  });

  res.json({ success: true, deletedCount });
});

export { router as uploadsRouter };
