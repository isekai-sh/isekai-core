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

/** A transfer that makes no progress for this long has failed. */
const STALL_MS = 60_000;

interface SendOptions {
  /** From 0 to 1 */
  onProgress(done: number): void;
  signal: AbortSignal;
}

/** Puts a file into the storage. Not with fetch, which does not tell how far it is. */
function send(url: string, file: File, type: string, { onProgress, signal }: SendOptions) {
  return new Promise<void>((resolve, reject) => {
    const transfer = new XMLHttpRequest();
    let timer: ReturnType<typeof setTimeout>;
    const stop = () => transfer.abort();
    const end = (error?: string) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      if (error) reject(new Error(error));
      else resolve();
    };
    const watch = () => {
      clearTimeout(timer);
      timer = setTimeout(stop, STALL_MS);
    };
    transfer.upload.onprogress = ({ loaded, total }) => {
      watch();
      if (total > 0) onProgress(loaded / total);
    };
    transfer.onload = () =>
      end(
        transfer.status >= 200 && transfer.status < 300
          ? undefined
          : `The storage refused the file (error ${transfer.status}).`
      );
    transfer.onerror = () => end('The file could not be sent. Check your connection.');
    transfer.onabort = () => end(signal.aborted ? 'Cancelled' : 'Sending took too long.');
    transfer.open('PUT', url);
    transfer.setRequestHeader('Content-Type', type);
    signal.addEventListener('abort', stop);
    watch();
    if (signal.aborted) end('Cancelled');
    else transfer.send(file);
  });
}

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
  send,
  /** Adds an uploaded file to a post. Safe to repeat. */
  complete: (file: UploadedFile) => request<void>('/uploads/complete', json('POST', file)),
  remove: (fileId: string) => request<void>(`/uploads/${fileId}`, json('DELETE')),
};
