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

import {
  FILE_MAY_BE_LIVE,
  filesInOrder,
  isFullyLive,
  MAY_BE_LIVE_MESSAGE,
  markFailed,
  mayBeLive,
  savePublished,
} from '@isekai/shared';
import { prisma } from '../db/index.js';
import { AppError } from '../middleware/error.js';
import { queueStorageCleanup } from '../queues/storage-cleanup.js';
import { publishPostNow, serializeDeviation, withFiles } from './deviation-actions.js';
import type { DeviationWithFiles } from './deviation-actions.js';
import { logger } from './logger.js';

/**
 * The artist's two answers about a post that may already be live: "It is live", with its
 * link, and "Publish again". Nothing else clears that state.
 */

const ANSWERABLE_STATUSES = ['failed', 'draft'] as const;

/** The link of a DeviantArt post without query or fragment. */
function parseDeviationUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new AppError(400, 'This is not a valid link');
  }
  const isDeviantArt = ['www.deviantart.com', 'deviantart.com'].includes(url.hostname);
  const path = url.pathname.replace(/\/+$/, '');
  const isPost = /^\/[\w-]+\/art\/[^/]*\d+$/.test(path) || /^\/deviation\/[\w-]+$/.test(path);
  if (!['https:', 'http:'].includes(url.protocol) || !isDeviantArt || !isPost) {
    throw new AppError(
      400,
      'Paste the link of the post on DeviantArt, like https://www.deviantart.com/name/art/title-123'
    );
  }
  return `https://www.deviantart.com${path}`;
}

/** The file the answer is about. Its id can be left out when there is only one. */
function findUncertainFile(post: DeviationWithFiles, fileId: string | undefined) {
  if (['scheduled', 'publishing', 'uploading'].includes(post.status)) {
    throw new AppError(409, 'This post is still being published or checked. Try again later.');
  }
  const uncertain = post.files.filter((file) => mayBeLive([file]));
  if (uncertain.length === 0) {
    throw new AppError(409, 'This post has no file waiting for an answer');
  }
  if (!fileId && uncertain.length > 1) {
    throw new AppError(400, 'Several files of this post may be live, so fileId is required');
  }
  const file = fileId ? uncertain.find((candidate) => candidate.id === fileId) : uncertain[0];
  if (!file) throw new AppError(404, 'This file is not waiting for an answer');
  return file;
}

/** The uncertain file, only while its post is at rest. So one answer wins. */
function unansweredFile(post: DeviationWithFiles, fileId: string) {
  return {
    id: fileId,
    ...FILE_MAY_BE_LIVE,
    deviation: {
      id: post.id,
      userId: post.userId,
      status: { in: [...ANSWERABLE_STATUSES] },
      executionLockId: null,
    },
  };
}

const ALREADY_ANSWERED = 'This post changed or was already answered. Refresh and try again.';

async function reload(id: string): Promise<DeviationWithFiles> {
  return prisma.deviation.findUniqueOrThrow({ where: { id }, include: withFiles });
}

/** What is left after an answer. Only `failed` posts are shown to the artist for a retry. */
async function keepAsFailed(post: DeviationWithFiles) {
  const live = post.files.filter((file) => file.publishState === 'published').length;
  const message = mayBeLive(post.files)
    ? MAY_BE_LIVE_MESSAGE
    : `${live} of ${post.files.length} files are live. Retry to publish the rest.`;
  const updated = await prisma.deviation.update({
    where: { id: post.id },
    data: { ...markFailed(message, post.failedAt ?? undefined), updatedAt: new Date() },
  });
  return serializeDeviation(updated, post.files);
}

export async function confirmLive(
  post: DeviationWithFiles,
  link: string,
  fileId: string | undefined
) {
  const file = findUncertainFile(post, fileId);
  const url = parseDeviationUrl(link);

  const taken = await prisma.deviation.findFirst({
    where: {
      userId: post.userId,
      OR: [
        { id: { not: post.id }, deviationUrl: url },
        { files: { some: { id: { not: file.id }, daUrl: url } } },
      ],
    },
    select: { title: true },
  });
  if (taken) {
    throw new AppError(409, `This link already belongs to "${taken.title}"`);
  }

  const answered = await prisma.deviationFile.updateMany({
    where: unansweredFile(post, file.id),
    data: { publishState: 'published', daUrl: url },
  });
  if (answered.count === 0) throw new AppError(409, ALREADY_ANSWERED);

  const current = await reload(post.id);
  if (!isFullyLive(current.files, current.uploadMode)) return keepAsFailed(current);

  const [first] = filesInOrder(current.files).filter((row) => row.publishState === 'published');
  await savePublished(
    prisma,
    current,
    { deviationId: first.daDeviationId, url: first.daUrl ?? url },
    logger,
    file.publishStartedAt ?? new Date()
  );
  try {
    await queueStorageCleanup(post.id, post.userId);
  } catch (error) {
    logger.warn('Failed to queue storage cleanup, the files stay in storage', {
      deviationId: post.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  const saved = await reload(post.id);
  return serializeDeviation(saved, saved.files);
}

export async function publishAgain(post: DeviationWithFiles, fileId: string | undefined) {
  const file = findUncertainFile(post, fileId);

  const answered = await prisma.deviationFile.updateMany({
    where: unansweredFile(post, file.id),
    data: {
      publishState: 'pending',
      publishStartedAt: null,
      // A new upload: the old item may be used up, or still lead to a live post
      stashItemId: null,
      stashOutdated: false,
    },
  });
  if (answered.count === 0) throw new AppError(409, ALREADY_ANSWERED);

  const current = await reload(post.id);
  if (mayBeLive(current.files)) return keepAsFailed(current);
  return publishPostNow(current);
}
