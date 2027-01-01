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

/** Files that were sent straight to the storage: check them and save them on their post. */

import { claimUpload, isThumbnailMimeType, THUMBNAIL_VERSION } from '@isekai/shared/storage';
import type { Deviation, DeviationFile, Prisma } from '../db/index.js';
import { AppError } from '../middleware/error.js';
import { syncStashItem } from './stash-copy.js';
import { getPublicUrl, getStoredObject } from './upload-service.js';

/** An upload that is not attached to a post within this time is deleted. */
export const UPLOAD_HOLD_MS = 24 * 60 * 60 * 1000;

export const MAX_FILES_PER_POST = 100;

export interface Upload {
  fileId: string;
  storageKey: string;
  originalFilename: string;
  mimeType: string;
  fileSize: number;
  width?: number | null;
  height?: number | null;
  duration?: number | null;
}

/** The object has to be in storage, with the size and type the client says it has. */
export async function assertUploaded(storageKey: string, mimeType: string, fileSize: number) {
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

/**
 * Save a reserved upload as the last file of its post, in a transaction that holds the post.
 * Queue its thumbnail afterwards if `thumbnailStatus` is pending.
 */
export async function attachUpload(
  tx: Prisma.TransactionClient,
  post: Deviation & { files: DeviationFile[] },
  upload: Upload
): Promise<DeviationFile> {
  if (post.files.length >= MAX_FILES_PER_POST) {
    throw new AppError(400, `A post can have at most ${MAX_FILES_PER_POST} files.`);
  }
  if (!(await claimUpload(tx, upload.storageKey))) {
    throw new AppError(409, 'This upload was already used or has expired. Upload the file again.');
  }

  const thumbnailable = isThumbnailMimeType(upload.mimeType);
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
}
