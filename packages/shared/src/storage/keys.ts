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

import { randomUUID } from 'crypto';

/**
 * Generate a storage key for a deviation file.
 *
 * Format: {pathPrefix}deviations/{userId}/{sanitized-filename}---{shortUuid}.{ext}
 *
 * @param userId - User ID who owns the file
 * @param filename - Original filename
 * @param pathPrefix - Optional path prefix for multi-tenant storage (default: "")
 * @returns Storage key path
 */
export function generateStorageKey(
  userId: string,
  filename: string,
  pathPrefix: string = ''
): string {
  // Extract filename without extension
  const filenameWithoutExt = filename.replace(/\.[^/.]+$/, '');

  // Sanitize: replace special characters with hyphens, limit length
  const sanitized = filenameWithoutExt.replace(/[^a-zA-Z0-9-_]/g, '-').slice(0, 50);

  // Get short UUID for uniqueness (first 8 chars)
  const shortUuid = randomUUID().split('-')[0];

  // Get extension (default to jpg if none). Without a dot this is the whole filename.
  const ext =
    filename
      .split('.')
      .pop()!
      .replace(/[^a-zA-Z0-9]/g, '')
      .slice(0, 20) || 'jpg';

  return `${uploadFolder(userId, pathPrefix)}${sanitized}---${shortUuid}.${ext}`;
}

function uploadFolder(userId: string, pathPrefix: string): string {
  return `${pathPrefix}deviations/${userId}/`;
}

/** True if the key is one that `generateStorageKey` can have made for this user. */
export function isUploadKeyOf(userId: string, key: string, pathPrefix: string = ''): boolean {
  const folder = uploadFolder(userId, pathPrefix);
  return key.startsWith(folder) && /^[\w-]+\.[a-zA-Z0-9]+$/.test(key.slice(folder.length));
}

export const THUMBNAIL_VERSION = 1;
export const THUMBNAIL_WIDTHS = [128, 256, 400, 800, 1200] as const;
export const THUMBNAIL_QUEUE_NAME = 'image-thumbnails';

export interface ThumbnailJobData {
  deviationFileId: string;
  targetVersion: number;
}

export function isThumbnailMimeType(mimeType: string): boolean {
  return mimeType.startsWith('image/');
}

/** Deterministic and prefix-safe derivative key for idempotent thumbnail writes. */
export function generateThumbnailStorageKey(
  originalStorageKey: string,
  width: number,
  version: number = THUMBNAIL_VERSION
): string {
  return `${originalStorageKey}.derivatives/thumb/v${version}/${width}.webp`;
}
