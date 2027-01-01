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

import { request } from '@/lib/request';
import { json } from './query';

export interface UploadTarget {
  /** Send the file there with PUT */
  uploadUrl: string;
  fileId: string;
  storageKey: string;
}

export interface UploadedFile {
  fileId: string;
  deviationId: string;
  storageKey: string;
  originalFilename: string;
  mimeType: string;
  fileSize: number;
  width?: number;
  height?: number;
  duration?: number;
}

/** The files of a post. The post itself comes from `posts.create`. */
export const uploads = {
  start: (file: { filename: string; contentType: string; fileSize: number }) =>
    request<UploadTarget>('/uploads/presigned', json('POST', file)),
  /** Adds an uploaded file to a post. Safe to repeat. */
  complete: (file: UploadedFile) => request<void>('/uploads/complete', json('POST', file)),
  remove: (fileId: string) => request<void>(`/uploads/${fileId}`, json('DELETE')),
};
