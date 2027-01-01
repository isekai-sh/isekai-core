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

/**
 * What people do with posts, each for up to MAX_BATCH of them. A post that is refused, with the
 * reason in words, does not stop the others.
 *
 * Changes inside the database lock their posts, look at them again and save everything at once.
 * Changes that also move a job of the publisher run one post after the other.
 */
import { mayBeLive, NO_FILE_MAY_BE_LIVE, returnToDraft } from '@isekai/shared';
import type {
  BatchResult,
  EditedBefore,
  EditInput,
  EditResult,
  KeepInput,
  KeepResult,
  KeptBefore,
  PostChanges,
  PostDetail,
  PostIdsInput,
  PostRow,
  PostState,
  RefusedPost,
  RemoveInput,
  ScheduleInput,
  ScheduleResult,
} from '@isekai/shared/api';
import { logFailure } from '@isekai/shared/service';
import { lockPosts } from '@isekai/shared/storage';
import { Prisma, prisma } from '../db/index.js';
import { AppError } from '../middleware/error.js';
import { publishDeviationNow } from '../queues/deviation-publisher.js';
import { afterCommit } from './after-commit.js';
import { moveToTrash, restoreFromTrash } from './curation-actions.js';
import { deletePost } from './delete-post.js';
import {
  cancelPost,
  closeHelperJobs,
  parseScheduleDate,
  publishPostNow,
  reschedulePost,
  returnPostToDraft,
  schedulePost,
  withFiles,
} from './deviation-actions.js';
import { editPost, type PostChanges as StoredChanges } from './edit-post.js';
import { assertNotPaused } from './pause.js';
import {
  editBlock,
  FAILED_JOB,
  isUnchecked,
  postDetail,
  postNotFound,
  postRowSelect,
  postRowsByIds,
  postState,
} from './post-row.js';
import { assertNotInBrowser } from './stash-copy.js';

type Tx = Prisma.TransactionClient;

/** Prisma ends a transaction after 5 seconds otherwise. */
const MANY_POSTS = { timeout: 60_000 };

const withEverything = {
  user: postRowSelect.user,
  automation: postRowSelect.automation,
  scheduledByAgentKey: postRowSelect.scheduledByAgentKey,
  saleQueue: postRowSelect.saleQueue,
  subscriptionQueues: postRowSelect.subscriptionQueues,
  files: withFiles.files,
} as const satisfies Prisma.DeviationInclude;
type Post = Prisma.DeviationGetPayload<{ include: typeof withEverything }>;

// ---------------------------------------------------------------------------
// Refusing
// ---------------------------------------------------------------------------

const WHERE_IT_IS: Record<PostState, string> = {
  review: 'It is still in Review. Keep it first',
  ready: 'It is in Ready',
  scheduled: 'It has a time. Unschedule it first',
  sending: 'It is going out now',
  waiting_helper: 'It waits for your browser helper',
  published: 'It is published already',
  failed: 'It is in Failed',
  trash: 'It is in Trash. Restore it first',
};

function requireState(post: Post, ...allowed: PostState[]): PostState {
  const state = postState(post);
  if (!allowed.includes(state)) {
    throw new AppError(
      409,
      WHERE_IT_IS[state],
      state === 'sending' ? { code: 'being_published' } : {}
    );
  }
  return state;
}

function requireCertainty(post: Post): void {
  if (!mayBeLive(post.files)) return;
  if (post.status === 'scheduled') {
    throw new AppError(409, 'DeviantArt is being asked whether it is live. Wait for the answer', {
      code: 'may_be_live',
    });
  }
  throw new AppError(409, 'It may already be live. Answer that first', { code: 'may_be_live' });
}

const justChanged = () =>
  new AppError(409, 'It changed just now. Look at it again', { code: 'changed' });

class Refusals {
  readonly refused: RefusedPost[] = [];

  add(id: string, title: string | null, error: unknown): void {
    const isKnown = error instanceof AppError;
    if (!isKnown) logFailure(`[Posts] Could not change post ${id}:`, error);
    this.refused.push({
      id,
      title,
      reason: isKnown ? error.message : 'Something went wrong. Try again',
      ...(isKnown && error.code ? { code: error.code } : {}),
    });
  }

  /** Someone else's posts do not exist for this account. */
  addMissing(ids: string[], posts: Post[]): void {
    const found = new Set(posts.map(({ id }) => id));
    for (const id of ids) {
      if (!found.has(id)) this.add(id, null, new AppError(404, 'It was deleted'));
    }
  }
}

const load = (db: Tx, userId: string, ids: string[]): Promise<Post[]> =>
  db.deviation.findMany({
    where: { id: { in: ids }, userId },
    include: withEverything,
  });

/** In the order the person has them */
const inOrder = (ids: string[], posts: Post[]): Post[] => {
  const byId = new Map(posts.map((post) => [post.id, post]));
  return ids.flatMap((id) => byId.get(id) ?? []);
};

/** One post after the other, for changes that also move a job. */
async function oneByOne(
  userId: string,
  ids: string[],
  change: (post: Post) => Promise<unknown>
): Promise<BatchResult> {
  const refusals = new Refusals();
  const posts = inOrder(ids, await load(prisma, userId, ids));
  refusals.addMissing(ids, posts);
  const done: string[] = [];
  for (const post of posts) {
    try {
      await change(post);
      done.push(post.id);
    } catch (error) {
      refusals.add(post.id, post.title, error);
    }
  }
  return { posts: await postRowsByIds(userId, done), refused: refusals.refused };
}

/**
 * All in one transaction with the posts locked. `change` gets one post at a time and refuses it by
 * throwing an AppError before it changes anything. Any other error undoes everything.
 */
async function together(
  userId: string,
  ids: string[],
  change: (tx: Tx, post: Post) => Promise<unknown>
): Promise<BatchResult> {
  const own = await prisma.deviation.findMany({
    where: { id: { in: ids }, userId },
    select: { id: true },
  });
  const { done, refusals } = await prisma.$transaction(async (tx) => {
    const refusals = new Refusals();
    const done: string[] = [];
    await lockPosts(
      tx,
      own.map(({ id }) => id)
    );
    const posts = inOrder(ids, await load(tx, userId, ids));
    refusals.addMissing(ids, posts);
    for (const post of posts) {
      try {
        await change(tx, post);
        done.push(post.id);
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        refusals.add(post.id, post.title, error);
      }
    }
    return { done, refusals };
  }, MANY_POSTS);
  return { posts: await postRowsByIds(userId, done), refused: refusals.refused };
}

// ---------------------------------------------------------------------------
// Review and Trash
// ---------------------------------------------------------------------------

/** Tags without repeats, whatever their case. The first spelling stays. */
export function uniqueTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  return tags.filter((tag) => {
    const key = tag.toLowerCase();
    return !seen.has(key) && seen.add(key);
  });
}

/** A draft that something took between two looks at it */
const requireFree = (post: Post) => {
  if (post.executionLockId || post.scheduledAt) throw justChanged();
};

export async function keepPosts(
  userId: string,
  { ids, addTags = [] }: KeepInput
): Promise<KeepResult> {
  const before: KeptBefore[] = [];
  const now = new Date();
  const result = await together(userId, ids, async (tx, post) => {
    const state = requireState(post, 'review', 'ready') as KeptBefore['state'];
    requireFree(post);
    const lookedAt = state === 'ready' && !isUnchecked(post);
    await tx.deviation.update({
      where: { id: post.id },
      data: {
        tags: uniqueTags([...post.tags, ...addTags]),
        // One that somebody kept before keeps its place in the list
        ...(lookedAt ? {} : { status: 'draft', curationStatus: 'curated', curatedAt: now }),
        updatedAt: now,
      },
    });
    before.push({ id: post.id, state, lookedAt, tags: post.tags });
  });
  return { ...result, before };
}

export function undoKeep(userId: string, items: KeptBefore[]): Promise<BatchResult> {
  const before = new Map(items.map((item) => [item.id, item]));
  return together(userId, [...before.keys()], async (tx, post) => {
    requireState(post, 'ready');
    requireFree(post);
    const { state, lookedAt, tags } = before.get(post.id)!;
    await tx.deviation.update({
      where: { id: post.id },
      data: {
        tags,
        ...(state === 'review' ? { status: 'review', curatedAt: null } : {}),
        ...(state === 'ready' && !lookedAt ? { curationStatus: 'uncurated', curatedAt: null } : {}),
        updatedAt: new Date(),
      },
    });
  });
}

/** To Trash, where they can be restored for some days. */
export function rejectPosts(userId: string, { ids }: PostIdsInput): Promise<BatchResult> {
  return together(userId, ids, async (tx, post) => {
    const state = requireState(post, 'review', 'ready');
    requireCertainty(post);
    const moved = await moveToTrash(tx, {
      userId,
      postIds: [post.id],
      from: state === 'review' ? 'review' : 'draft',
      also: NO_FILE_MAY_BE_LIVE,
    });
    if (moved.length === 0) throw justChanged();
  });
}

export function restorePosts(userId: string, { ids }: PostIdsInput): Promise<BatchResult> {
  return together(userId, ids, async (tx, post) => {
    if (postState(post) !== 'trash') throw new AppError(409, 'It is not in Trash');
    const restored = await restoreFromTrash(tx, { userId, postIds: [post.id] });
    if (restored.length === 0) throw new AppError(409, 'It is being deleted for good');
  });
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

/** An empty description is none, so that an automation can fill it in. */
const storedDescription = (text: string | undefined) =>
  text === undefined ? undefined : text || null;

function requireEditable(post: Post): void {
  const reason = editBlock(post);
  if (!reason) return;
  const state = postState(post);
  throw new AppError(409, reason, {
    ...(state === 'sending' ? { code: 'being_published' as const } : {}),
    ...(mayBeLive(post.files) ? { code: 'may_be_live' as const } : {}),
  });
}

/** Only if nobody changed it since it was read */
const saveText = (post: Post, changes: StoredChanges) =>
  editPost(post, changes, { updatedAt: post.updatedAt });

export async function editPosts(
  userId: string,
  { ids, addTags = [], removeTags = [], folderIds, description }: EditInput
): Promise<EditResult> {
  const before: EditedBefore[] = [];
  const removed = new Set(removeTags.map((tag) => tag.toLowerCase()));
  const result = await oneByOne(userId, ids, async (post) => {
    requireEditable(post);
    const tags = uniqueTags([...post.tags, ...addTags]).filter(
      (tag) => !removed.has(tag.toLowerCase())
    );
    await saveText(post, {
      ...(addTags.length + removeTags.length > 0 ? { tags } : {}),
      galleryIds: folderIds,
      description: storedDescription(description),
    });
    before.push({
      id: post.id,
      tags: post.tags,
      folderIds: post.galleryIds,
      description: post.description ?? '',
    });
  });
  return { ...result, before };
}

export function undoEdit(userId: string, items: EditedBefore[]): Promise<BatchResult> {
  const before = new Map(items.map((item) => [item.id, item]));
  return oneByOne(userId, [...before.keys()], async (post) => {
    requireEditable(post);
    const { tags, folderIds, description } = before.get(post.id)!;
    await saveText(post, {
      tags,
      galleryIds: folderIds,
      description: storedDescription(description),
    });
  });
}

/** Save the panel. Somebody else's change in between is a 409 with the post as it is now. */
export async function savePost(
  userId: string,
  id: string,
  { version, ...changes }: PostChanges
): Promise<PostDetail> {
  const changedElsewhere = async () =>
    new AppError(409, 'This post was changed elsewhere.', {
      code: 'changed',
      post: await postDetail(userId, id),
    });

  const [post] = await load(prisma, userId, [id]);
  if (!post) throw postNotFound();
  if (post.updatedAt.toISOString() !== version) throw await changedElsewhere();
  requireEditable(post);

  const { onePostPerFile, isMature } = changes;
  try {
    await saveText(post, {
      title: changes.title,
      description: storedDescription(changes.description),
      tags: changes.tags && uniqueTags(changes.tags),
      galleryIds: changes.folderIds,
      isMature,
      matureLevel: isMature === false ? null : changes.matureLevel,
      allowComments: changes.allowComments,
      allowFreeDownload: changes.allowDownload,
      isAiGenerated: changes.isAiGenerated,
      noAi: changes.noAi,
      addWatermark: changes.watermark,
      displayResolution: changes.displaySize,
      uploadMode: onePostPerFile === undefined ? undefined : onePostPerFile ? 'multiple' : 'single',
    });
  } catch (error) {
    const now = await prisma.deviation.findUnique({ where: { id }, select: { updatedAt: true } });
    if (!now) throw postNotFound();
    if (error instanceof AppError && now.updatedAt.toISOString() !== version) {
      throw await changedElsewhere();
    }
    throw error;
  }
  return postDetail(userId, id);
}

// ---------------------------------------------------------------------------
// Going out
// ---------------------------------------------------------------------------

/** How many of these posts get a job they did not have. Moving one costs nothing. */
export async function countWithoutTime(userId: string, ids: string[]): Promise<number> {
  const timed = await prisma.deviation.count({
    where: { id: { in: ids }, userId, status: 'scheduled' },
  });
  return ids.length - timed;
}

export async function schedulePosts(
  userId: string,
  { items }: ScheduleInput
): Promise<ScheduleResult> {
  const before: ScheduleResult['before'] = [];
  const times = new Map(items.map(({ id, at }) => [id, at]));
  const result = await oneByOne(userId, [...times.keys()], async (post) => {
    const state = requireState(post, 'ready', 'scheduled', 'failed');
    requireCertainty(post);
    const at = parseScheduleDate(times.get(post.id));
    const was = { id: post.id, at: state === 'scheduled' ? timeOf(post) : null };
    await (state === 'scheduled' ? reschedulePost(post, at) : schedulePost(post, at));
    before.push(was);
  });
  return { ...result, before };
}

const timeOf = (post: Post) => (post.scheduledAt ?? post.actualPublishAt)?.toISOString() ?? null;

export async function unschedulePosts(
  userId: string,
  { ids }: PostIdsInput
): Promise<ScheduleResult> {
  const before: ScheduleResult['before'] = [];
  const result = await oneByOne(userId, ids, async (post) => {
    const state = postState(post);
    if (state !== 'scheduled' && state !== 'sending') throw new AppError(409, 'It has no time');
    requireState(post, 'scheduled');
    // One that may be live goes to Failed, where the person answers that
    await cancelPost(post);
    before.push({ id: post.id, at: timeOf(post) });
  });
  return { ...result, before };
}

/** Also for Retry of a post for everyone. */
export async function publishPosts(userId: string, { ids }: PostIdsInput): Promise<BatchResult> {
  await assertNotPaused(userId);
  return oneByOne(userId, ids, async (post) => {
    requireState(post, 'ready', 'scheduled', 'failed');
    requireCertainty(post);
    await publishPostNow(post);
  });
}

/** Failed posts, and posts for subscribers that should not wait for the browser helper any more. */
export function movePostsToReady(userId: string, { ids }: PostIdsInput): Promise<BatchResult> {
  return oneByOne(userId, ids, async (post) => {
    const state = postState(post);
    if (state !== 'failed' && state !== 'waiting_helper') {
      throw new AppError(
        409,
        'It has not failed',
        state === 'sending' ? { code: 'being_published' } : {}
      );
    }
    requireCertainty(post);
    if (post.status === 'failed') return returnPostToDraft(post);
    if (post.status !== 'draft') {
      throw new AppError(409, 'Its private copy is being uploaded. Try again in a minute');
    }
    await prisma.$transaction(async (tx) => {
      await closeHelperJobs(tx, post);
      const moved = await tx.deviation.updateMany({
        where: { id: post.id, status: 'draft' },
        data: { automationId: null, updatedAt: new Date() },
      });
      if (moved.count === 0) throw justChanged();
    });
  });
}

/** Delete for good. One that may be live only by itself, after a warning. */
export async function removePosts(
  userId: string,
  { ids, mayBeLive: isWarned }: RemoveInput
): Promise<BatchResult> {
  if (isWarned && ids.length > 1) {
    throw new AppError(400, 'Delete posts that may be live one by one', {
      fields: { ids: 'Only one' },
    });
  }
  const gone = new Map<string, PostRow>();
  const rows = new Map((await postRowsByIds(userId, ids)).map((row) => [row.id, row]));
  const result = await oneByOne(userId, ids, async (post) => {
    await assertNotInBrowser(post.id);
    await deletePost(post, { isWarned });
    gone.set(post.id, rows.get(post.id)!);
  });
  return { ...result, posts: [...gone.values()] };
}

// ---------------------------------------------------------------------------
// Subscribers
// ---------------------------------------------------------------------------

const AGAIN = {
  status: 'pending',
  attempts: 0,
  processingBy: null,
  lockedAt: null,
  completedAt: null,
  errorMessage: null,
  errorDetails: Prisma.DbNull,
  screenshotKey: null,
} as const satisfies Prisma.SubscriptionQueueUncheckedUpdateManyInput;

/**
 * Try a post for subscribers again. Its job waits for the browser helper, and without a private
 * copy on DeviantArt it is uploaded first.
 */
export async function retryForSubscribers(userId: string, id: string): Promise<PostRow> {
  await assertNotPaused(userId);
  const upload = await prisma.$transaction(async (tx) => {
    const [own] = await load(tx, userId, [id]);
    if (!own) throw postNotFound();
    await lockPosts(tx, [id]);
    const [post] = await load(tx, userId, [id]);
    if (!post) throw postNotFound();
    requireCertainty(post);

    const jobs = post.subscriptionQueues.filter((job) =>
      (FAILED_JOB.status.in as string[]).includes(job.status)
    );
    if (postState(post) !== 'failed' || jobs.length === 0) {
      throw new AppError(409, 'This post has not failed for subscribers.');
    }
    const job = jobs.sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt))[0];
    const needsUpload = !post.stashItemId;
    await tx.subscriptionQueue.updateMany({
      where: {
        deviationId: id,
        targetTierName: job.targetTierName,
        targetTierNames: { equals: job.targetTierNames },
        // A check looked at the copy that is gone now
        OR: [FAILED_JOB, ...(needsUpload ? [{ dryRun: true, status: 'completed' as const }] : [])],
      },
      data: { ...AGAIN, ...(needsUpload ? { result: Prisma.DbNull } : {}) },
    });

    const now = new Date();
    await tx.deviation.update({
      where: { id },
      data: needsUpload
        ? {
            status: 'scheduled',
            stashOnly: true,
            scheduledAt: now,
            actualPublishAt: now,
            jitterSeconds: 0,
            retryCount: 0,
            errorMessage: null,
            executionVersion: { increment: 1 },
            updatedAt: now,
          }
        : { ...returnToDraft(null), updatedAt: now },
    });
    return needsUpload ? post : null;
  });

  if (upload) {
    // If this fails, past-due recovery queues it
    await afterCommit('queue the private copy of a post', () =>
      publishDeviationNow(id, userId, upload.uploadMode)
    );
  }
  const [row] = await postRowsByIds(userId, [id]);
  if (!row) throw postNotFound();
  return row;
}
