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
  getPresignedUploadUrl,
  isUploadKeyOf,
} from '../lib/upload-service.js';
import { deleteFiles, reserveUpload } from '@isekai/shared/storage';
import { queueThumbnailGenerationNonFatal } from '../queues/thumbnails.js';
import { assertUploaded, attachUpload, UPLOAD_HOLD_MS, type Upload } from '../lib/attach-upload.js';
import { lockPostForEdit, lockPostsWithFiles } from '../lib/deviation-files.js';
import { syncStashItem } from '../lib/stash-copy.js';

const router = Router();

const INVALID_TYPE = 'This type of file does not work. Use JPEG, PNG, GIF, WebP, MP4, WebM or MOV.';
const INVALID_SIZE = 'This file is larger than 50 MB.';

/** Without the file, its post would look safe to publish again. */
function assertNotMaybeLive(files: Pick<DeviationFile, 'publishState'>[]) {
  if (mayBeLive(files)) throw new AppError(409, MAY_BE_LIVE_MESSAGE, { code: 'may_be_live' });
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

// Complete upload (link file to its post). A repeated request for the same file succeeds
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

  const createdFile = await prisma.$transaction(async (tx) => {
    const post = await lockPostForEdit(tx, upload.deviationId, user.id);

    const saved = await tx.deviationFile.findUnique({ where: { id: upload.fileId } });
    if (isAttached(saved)) return null;
    if (saved) throw new AppError(409, 'This file id is already used');
    return attachUpload(tx, post, upload as Upload);
  });

  if (createdFile?.thumbnailStatus === 'pending') {
    await queueThumbnailGenerationNonFatal(createdFile.id);
  }

  res.json({ success: true });
});

async function deleteOwnFile(
  tx: Prisma.TransactionClient,
  { id, deviationId }: Pick<DeviationFile, 'id' | 'deviationId'>,
  userId: string
): Promise<number> {
  const [post] = await lockPostsWithFiles(tx, [deviationId], userId);
  const removed = post?.files.filter((file) => file.id === id) ?? [];
  if (removed.length === 0) return 0;
  assertNotMaybeLive(removed);
  const count = await deleteFiles(tx, [id]);
  await syncStashItem(tx, post.id, removed);
  return count;
}

// Delete file
router.delete('/:fileId', async (req, res) => {
  const { fileId } = req.params;
  const user = req.user!;

  const file = await prisma.deviationFile.findFirst({
    where: { id: fileId, deviation: { userId: user.id } },
  });
  const count = file ? await prisma.$transaction((tx) => deleteOwnFile(tx, file, user.id)) : 0;
  if (count === 0) {
    throw new AppError(404, 'This file was deleted already.');
  }

  res.status(204).send();
});

export { router as uploadsRouter };
