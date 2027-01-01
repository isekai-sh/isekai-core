import {
  FILE_CAN_BE_SENT,
  filesInOrder,
  filesToPublish,
  mayBeLive,
  MayBeLiveError,
} from '@isekai/shared';
import type { PublishResult, UploadMode } from '@isekai/shared';
import { prisma, type Deviation, type DeviationFile, type User } from '../db/index.js';
import {
  isStashItemGone,
  publishStashItem,
  refreshTokenIfNeeded,
  uploadToStash,
} from './deviantart.js';

type FileOutcome = 'pending' | 'failed' | 'unknown';

const SAVE_RETRY_DELAYS_MS = [1_000, 3_000];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Save that a file is live. Tried a few times, because without it nobody knows.
 *
 * @throws the database error if it cannot be saved
 */
export async function saveFileResult(fileId: string, result: PublishResult): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await prisma.deviationFile.updateMany({
        where: { id: fileId },
        data: { publishState: 'published', daDeviationId: result.deviationId, daUrl: result.url },
      });
      return;
    } catch (error) {
      console.error(`Could not save that file ${fileId} is live at ${result.url}:`, error);
      if (attempt >= SAVE_RETRY_DELAYS_MS.length) throw error;
      await sleep(SAVE_RETRY_DELAYS_MS[attempt]);
    }
  }
}

/**
 * Save how a started file ended. If that fails it stays `started`, which is treated like
 * `unknown`.
 */
async function saveFileOutcome(fileId: string, publishState: FileOutcome): Promise<void> {
  try {
    await prisma.deviationFile.updateMany({
      where: { id: fileId, publishState: 'started' },
      data: { publishState, ...(publishState === 'unknown' ? {} : { publishStartedAt: null }) },
    });
  } catch (error) {
    console.error(`Could not save the state ${publishState} of file ${fileId}:`, error);
  }
}

/**
 * Mark a file as started right before its publish call. Only one worker can do this, and
 * only while it holds the post: after a long stall another one may have taken over.
 */
async function startFile(fileId: string, deviationId: string, lockId: string): Promise<void> {
  const now = new Date();
  // Also keeps the lock of a long multi-file post from going stale
  const held = await prisma.deviation.updateMany({
    where: {
      id: deviationId,
      executionLockId: lockId,
      status: { in: ['scheduled', 'publishing'] },
    },
    data: { executionLockedAt: now },
  });
  const started =
    held.count > 0 &&
    (await prisma.deviationFile.updateMany({
      where: { id: fileId, ...FILE_CAN_BE_SENT, deviation: { executionLockId: lockId } },
      data: { publishState: 'started', publishStartedAt: now },
    }));
  if (!started || started.count === 0) {
    throw new Error('Another worker took over this post, so this file was not sent');
  }
}

/** Make sure Sta.sh holds the current version of a file. */
async function stageFile(
  file: DeviationFile,
  deviation: Deviation,
  accessToken: string,
  isPrimary: boolean
): Promise<string> {
  if (file.stashItemId && !file.stashOutdated) return file.stashItemId;

  let itemId: string;
  try {
    itemId = await uploadToStash(file, deviation, accessToken, file.stashItemId);
  } catch (error) {
    if (!deviation.stashOnly && file.stashItemId && isStashItemGone(error)) {
      // Someone deleted it, or it was published outside Core
      await prisma.deviationFile.updateMany({
        where: { id: file.id, ...FILE_CAN_BE_SENT },
        data: { publishState: 'unknown' },
      });
      throw new MayBeLiveError(error);
    }
    throw error;
  }

  // The post's own id first: it keeps automations from picking a post that got this far
  if (isPrimary) {
    await prisma.deviation.update({
      where: { id: deviation.id },
      data: { stashItemId: itemId, updatedAt: new Date() },
    });
  }
  await prisma.deviationFile.updateMany({
    where: { id: file.id },
    data: { stashItemId: itemId, stashOutdated: false },
  });
  return itemId;
}

async function publishFile(
  file: DeviationFile,
  deviation: Deviation,
  user: User,
  lockId: string,
  isPrimary: boolean
): Promise<PublishResult> {
  // Refreshed for each file, as a long batch can outlive a token
  const accessToken = await refreshTokenIfNeeded(user);
  const itemId = await stageFile(file, deviation, accessToken, isPrimary);
  // No URL for Sta.sh-only items
  if (deviation.stashOnly) return { deviationId: itemId, url: '' };

  await startFile(file.id, deviation.id, lockId);

  let result: PublishResult;
  try {
    result = await publishStashItem(itemId, deviation, accessToken);
  } catch (error: any) {
    if (error.nothingPublished) {
      const wasAnswered = error.status && error.status !== 429;
      await saveFileOutcome(file.id, wasAnswered ? 'failed' : 'pending');
      throw error;
    }
    await saveFileOutcome(file.id, 'unknown');
    throw new MayBeLiveError(error);
  }

  try {
    await saveFileResult(file.id, result);
  } catch (error) {
    throw new MayBeLiveError(error);
  }
  return result;
}

/**
 * Publish the files of a post that are not live yet. Each file's state is saved before and
 * after its publish call, so a retry continues where this one stopped.
 */
export async function publishToDeviantArt(
  deviation: Deviation & { files: DeviationFile[] },
  user: User,
  uploadMode: UploadMode,
  lockId: string
): Promise<PublishResult[]> {
  if (!deviation.files || deviation.files.length === 0) {
    throw new Error('No files to upload');
  }

  const files = filesToPublish(deviation.files, uploadMode);
  if (files.length < deviation.files.length) {
    console.warn('Multi-image upload not yet supported. Uploading first file only.');
  }
  if (mayBeLive(files)) throw new MayBeLiveError();

  const primaryId = filesInOrder(files)[0].id;
  const results: PublishResult[] = [];
  let hasSent = false;

  for (const file of files) {
    if (file.publishState === 'published') {
      results.push({ deviationId: file.daDeviationId, url: file.daUrl ?? '' });
      continue;
    }

    // Space out the uploads to stay clear of the rate limit
    if (hasSent) await sleep(3000 + Math.random() * 1000);
    hasSent = true;
    results.push(await publishFile(file, deviation, user, lockId, file.id === primaryId));
  }

  return results;
}
