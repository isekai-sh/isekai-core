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

import type { DeviationFile, FilePublishState } from '@prisma/client';
import type { UploadMode } from '../index.js';

/**
 * Publishing state of each file of a post.
 *
 * DeviantArt has no documented way to ask what became of a publish call, and a repeated
 * call can put the image up twice. So `started` is saved before the call, and a file is
 * sent again only if DeviantArt refused it. Everything else is found in the gallery or
 * answered by the artist.
 */

/** `started`: a call is running, or its worker died. `unknown`: it ended without an answer. */
const MAY_BE_LIVE: FilePublishState[] = ['started', 'unknown'];

type FileState = Pick<DeviationFile, 'publishState'>;

export const MAY_BE_LIVE_MESSAGE =
  'This post may already be live on DeviantArt. Check your gallery, then say whether it is live or should be published again.';

export const CHECKING_MESSAGE =
  'DeviantArt did not confirm this post. Checking your gallery before anything is sent again.';

/** True if a file might be on DeviantArt without Core knowing. Nothing may publish it. */
export function mayBeLive(files: FileState[] | null | undefined): boolean {
  return (files ?? []).some((file) => MAY_BE_LIVE.includes(file.publishState));
}

/** Filter for posts that are safe to send. */
export const NO_FILE_MAY_BE_LIVE = {
  files: { none: { publishState: { in: MAY_BE_LIVE } } },
};

/** Filter for drafts whose Sta.sh item can go to subscribers: not used up by a publish. */
export const NO_FILE_WAS_PUBLISHED = {
  files: { none: { publishState: { in: [...MAY_BE_LIVE, 'published' as const] } } },
};

/** Filter for the files behind `mayBeLive`. */
export const FILE_MAY_BE_LIVE = { publishState: { in: MAY_BE_LIVE } };

/** Filter for files that may be sent. */
export const FILE_CAN_BE_SENT = {
  publishState: { in: ['pending', 'failed'] as FilePublishState[] },
};

type OrderedFile = Pick<DeviationFile, 'id' | 'sortOrder' | 'createdAt'>;

export function filesInOrder<T extends OrderedFile>(files: T[]): T[] {
  return [...files].sort(
    (a, b) =>
      a.sortOrder - b.sortOrder ||
      Number(a.createdAt) - Number(b.createdAt) ||
      (a.id < b.id ? -1 : 1)
  );
}

/**
 * The files that have to be live before the post is published. In multiple mode every file
 * becomes its own DeviantArt post. In single mode only the first one is sent, or the one
 * already sent if the order changed since.
 */
export function filesToPublish<T extends OrderedFile & FileState>(
  files: T[],
  uploadMode: UploadMode
): T[] {
  const ordered = filesInOrder(files);
  if (uploadMode === 'multiple') return ordered;
  const sent = ordered.find((file) => file.publishState === 'published' || mayBeLive([file]));
  return [sent ?? ordered[0]].filter(Boolean);
}

/** True if only the post itself is left to save. Running its job again sends nothing. */
export function isFullyLive(
  files: (OrderedFile & FileState)[] | null | undefined,
  uploadMode: UploadMode
): boolean {
  const required = filesToPublish(files ?? [], uploadMode);
  return required.length > 0 && required.every((file) => file.publishState === 'published');
}

/** A publish call ended without a clear answer. The file's state is saved as uncertain. */
export class MayBeLiveError extends Error {
  constructor(cause?: unknown) {
    super(MAY_BE_LIVE_MESSAGE, { cause });
    this.name = 'MayBeLiveError';
  }
}
