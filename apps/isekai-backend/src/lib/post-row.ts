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
 * The one place that turns a post of the database into the post that people see. Lists, counts,
 * agents and Home all use it, so a post has the same state everywhere.
 */
import { filesInOrder, isBeingPublished, mayBeLive } from '@isekai/shared';
import {
  TAB_OF_STATE,
  type PostDetail,
  type PostFile,
  type PostRow,
  type PostState,
  type SaleState,
  type Tab,
} from '@isekai/shared/api';
import { prisma } from '../db/index.js';
import type { Prisma } from '../db/index.js';
import { AppError } from '../middleware/error.js';
import { describeFailure, MAY_BE_LIVE } from './failure.js';
import { expectedTimes } from './pause.js';
import { getPublicUrl } from './upload-service.js';

const PICTURE_WIDTH = 400;
const LARGE_PICTURE_WIDTH = 1200;

/** What a row needs from the database. */
export const postRowSelect = {
  id: true,
  userId: true,
  title: true,
  status: true,
  tags: true,
  isMature: true,
  ingestSource: true,
  curationStatus: true,
  curatedAt: true,
  purgeAfter: true,
  generationQa: true,
  scheduledAt: true,
  actualPublishAt: true,
  publishedAt: true,
  failedAt: true,
  errorMessage: true,
  deviationUrl: true,
  stashItemId: true,
  stashOnly: true,
  thumbnailKey: true,
  executionLockId: true,
  executionLockedAt: true,
  createdAt: true,
  updatedAt: true,
  user: { select: { postingPausedAt: true } },
  automation: { select: { id: true, name: true } },
  scheduledByAgentKey: { select: { name: true } },
  saleQueue: { select: { status: true } },
  subscriptionQueues: {
    select: {
      id: true,
      status: true,
      dryRun: true,
      targetTierName: true,
      targetTierNames: true,
      errorMessage: true,
      updatedAt: true,
    },
  },
  files: {
    select: {
      id: true,
      sortOrder: true,
      createdAt: true,
      mimeType: true,
      storageKey: true,
      publishState: true,
      variants: { select: { width: true, storageKey: true } },
    },
  },
} as const satisfies Prisma.DeviationSelect;
export type PostRecord = Prisma.DeviationGetPayload<{ select: typeof postRowSelect }>;

// ---------------------------------------------------------------------------
// The state
// ---------------------------------------------------------------------------

/** States of a subscriber job. The browser helper still has to work on it, or has given up. */
export const OPEN_JOB = { status: { in: ['pending' as const, 'processing' as const] } };
export const FAILED_JOB = { status: { in: ['failed' as const, 'needs_attention' as const] } };

type Job = PostRecord['subscriptionQueues'][number];
const isOpen = (job: Pick<Job, 'status'>) => (OPEN_JOB.status.in as string[]).includes(job.status);
const isFailed = (job: Pick<Job, 'status'>) =>
  (FAILED_JOB.status.in as string[]).includes(job.status);

/**
 * Where a post for subscribers stands. Each has a check and then the job that sends it, and the
 * second one counts as soon as it exists: after an edit, the check of a failed post runs again.
 *
 * `WAITING_FOR_HELPER` and `FAILED_FOR_SUBSCRIBERS` are the same rule for the database, and so
 * is `helper` in post-list.ts.
 */
export function helperStage(jobs: Pick<Job, 'status' | 'dryRun'>[]): 'waiting' | 'failed' | null {
  const checks = jobs.filter((job) => job.dryRun);
  const sending = jobs.filter((job) => !job.dryRun);
  if (sending.some(isOpen)) return 'waiting';
  if (sending.some(isFailed)) return 'failed';
  if (checks.some(isOpen)) return 'waiting';
  if (checks.some(isFailed) && !checks.some((job) => job.status === 'completed')) return 'failed';
  return null;
}

const some = (where: Prisma.SubscriptionQueueWhereInput): Prisma.DeviationWhereInput => ({
  subscriptionQueues: { some: where },
});
const none = (where: Prisma.SubscriptionQueueWhereInput): Prisma.DeviationWhereInput => ({
  subscriptionQueues: { none: where },
});

/** Posts that wait for the browser helper, or for the upload before it. */
export const WAITING_FOR_HELPER: Prisma.DeviationWhereInput = {
  OR: [
    some({ dryRun: false, ...OPEN_JOB }),
    { AND: [none({ dryRun: false, ...FAILED_JOB }), some({ dryRun: true, ...OPEN_JOB })] },
  ],
};

const FAILED_FOR_SUBSCRIBERS: Prisma.DeviationWhereInput = {
  AND: [
    none({ dryRun: false, ...OPEN_JOB }),
    {
      OR: [
        some({ dryRun: false, ...FAILED_JOB }),
        {
          AND: [
            some({ dryRun: true, ...FAILED_JOB }),
            none({ dryRun: true, ...OPEN_JOB }),
            none({ dryRun: true, status: 'completed' }),
          ],
        },
      ],
    },
  ],
};

export function postState(
  post: Pick<
    PostRecord,
    'status' | 'stashOnly' | 'executionLockId' | 'executionLockedAt' | 'subscriptionQueues'
  >
): PostState {
  const stage = helperStage(post.subscriptionQueues);
  switch (post.status) {
    case 'draft':
    case 'stashed':
      if (stage === 'waiting') return 'waiting_helper';
      return stage === 'failed' ? 'failed' : 'ready';
    case 'scheduled':
    case 'uploading':
    case 'publishing':
      // Its private copy is on the way, and nobody else sees that
      if (post.stashOnly && stage === 'waiting') return 'waiting_helper';
      return post.status === 'scheduled' && !isBeingPublished(post) ? 'scheduled' : 'sending';
    case 'trashed':
      return 'trash';
    default:
      return post.status;
  }
}

const AT_REST = { status: { in: ['draft' as const, 'stashed' as const] } };

/** The posts of a tab. The same rule as `postState`, for the database. */
export function tabWhere(userId: string, tab: Tab): Prisma.DeviationWhereInput {
  switch (tab) {
    case 'review':
    case 'published':
      return { userId, status: tab };
    case 'trash':
      return { userId, status: 'trashed' };
    case 'ready':
      return { userId, ...AT_REST, NOT: [WAITING_FOR_HELPER, FAILED_FOR_SUBSCRIBERS] };
    case 'coming':
      return {
        userId,
        OR: [
          { status: { in: ['scheduled', 'uploading', 'publishing'] } },
          { ...AT_REST, ...WAITING_FOR_HELPER },
        ],
      };
    case 'failed':
      return { userId, OR: [{ status: 'failed' }, { ...AT_REST, ...FAILED_FOR_SUBSCRIBERS }] };
  }
}

/** Nobody has looked at it. The same rule as `curationScopeFilter('uncurated')`. */
export function isUnchecked(
  post: Pick<PostRecord, 'curationStatus' | 'ingestSource' | 'curatedAt'>
): boolean {
  if (post.curationStatus) return post.curationStatus === 'uncurated';
  return post.ingestSource === 'direct_to_draft' && !post.curatedAt;
}

// ---------------------------------------------------------------------------
// The row
// ---------------------------------------------------------------------------

const iso = (date: Date | null | undefined) => date?.toISOString() ?? null;

const SALE_STATES: Record<string, SaleState | null> = {
  pending: 'waiting',
  processing: 'listing',
  completed: 'listed',
  failed: 'failed',
  skipped: null,
};

type PictureFile = Pick<PostRecord['files'][number], 'mimeType' | 'storageKey' | 'variants'>;

/** The link of the largest thumbnail up to this width, or of the image until it has one. */
function pictureOf(file: PictureFile | undefined, maxWidth: number): string | null {
  if (!file) return null;
  const [best] = file.variants
    .filter((variant) => variant.width <= maxWidth)
    .sort((a, b) => b.width - a.width);
  if (best) return getPublicUrl(best.storageKey);
  return file.mimeType.startsWith('image/') ? getPublicUrl(file.storageKey) : null;
}

/** Who chose its time */
function plannedBy(post: PostRecord, state: PostState): PostRow['by'] {
  if (!['scheduled', 'sending', 'waiting_helper', 'published'].includes(state)) return null;
  if (post.scheduledByAgentKey) return { type: 'agent', name: post.scheduledByAgentKey.name };
  if (post.automation) return { type: 'automation', ...post.automation };
  return { type: 'you' };
}

const tiersOf = (job: Job) =>
  job.targetTierNames.length > 0 ? job.targetTierNames : [job.targetTierName];

/** The job that decides what the post says about subscribers. */
function decidingJob(post: PostRecord, state: PostState): Job | undefined {
  const jobs = [...post.subscriptionQueues].sort(
    (a, b) => Number(a.dryRun) - Number(b.dryRun) || Number(b.updatedAt) - Number(a.updatedAt)
  );
  if (state === 'waiting_helper') return jobs.find(isOpen);
  if (state === 'published') {
    return jobs.find((job) => !job.dryRun && job.status === 'completed');
  }
  if (state === 'failed' && helperStage(jobs) === 'failed') return newestFailedJob(jobs);
  return undefined;
}

const newestFailedJob = (jobs: Job[]) =>
  jobs.filter(isFailed).sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt))[0];

function problemOf(post: PostRecord, state: PostState, job: Job | undefined): PostRow['problem'] {
  if (state === 'failed') {
    // A private upload that failed marks the post and its job
    const isJobs = job && post.status !== 'failed';
    const message = isJobs ? job.errorMessage : (post.errorMessage ?? job?.errorMessage);
    const at = isJobs ? job.updatedAt : (post.failedAt ?? post.updatedAt);
    const failure = mayBeLive(post.files) ? MAY_BE_LIVE : describeFailure(message);
    return { ...failure, at: at.toISOString() };
  }
  if (state === 'scheduled' && post.errorMessage) {
    // It is tried again by itself, unless the login is needed for that
    const failure = describeFailure(post.errorMessage);
    const fix = failure.fix === 'reconnect' ? 'reconnect' : 'wait';
    return { ...failure, fix, at: post.updatedAt.toISOString() };
  }
  return null;
}

/** What the visual check of a generator saved with the image */
function checkOf({ generationQa }: PostRecord): PostRow['check'] {
  if (!generationQa || typeof generationQa !== 'object' || Array.isArray(generationQa)) return null;
  const { approved, reasons } = generationQa as { approved?: unknown; reasons?: unknown };
  if (typeof approved !== 'boolean') return null;
  return {
    passed: approved,
    reasons: (Array.isArray(reasons) ? reasons : []).flatMap((reason) => reason?.text ?? []),
  };
}

/** @param expected when a held post would go out, if the caller knows */
export function toPostRow(post: PostRecord, expected?: Date): PostRow {
  const state = postState(post);
  const job = decidingJob(post, state);
  const hasTime = state === 'scheduled' || state === 'sending';
  const [first] = filesInOrder(post.files);
  const kept = post.thumbnailKey ? getPublicUrl(post.thumbnailKey) : null;
  const isPublished = state === 'published';
  const picture = pictureOf(first, PICTURE_WIDTH);
  return {
    id: post.id,
    title: post.title,
    state,
    picture: isPublished ? (kept ?? picture) : (picture ?? kept),
    largePicture: isPublished ? null : pictureOf(first, LARGE_PICTURE_WIDTH),
    files: post.files.length,
    isMature: post.isMature,
    tags: post.tags,
    by: plannedBy(post, state),
    addedAt: post.createdAt.toISOString(),
    keptAt: iso(post.curatedAt),
    goesOutAt: hasTime ? iso(post.scheduledAt ?? post.actualPublishAt) : null,
    goesOutBy: hasTime ? iso(post.actualPublishAt ?? post.scheduledAt) : null,
    expectedAt: state === 'scheduled' ? iso(expected) : null,
    publishedAt: isPublished ? iso(post.publishedAt) : null,
    url: post.deviationUrl,
    audience: job ? { tiers: tiersOf(job) } : null,
    lookedAt: state !== 'review' && !isUnchecked(post),
    privateCopy: post.stashItemId !== null && !isPublished,
    inSales: post.saleQueue ? SALE_STATES[post.saleQueue.status] : null,
    trashUntil: state === 'trash' ? iso(post.purgeAfter) : null,
    check: checkOf(post),
    problem: problemOf(post, state, job),
  };
}

async function toRows(userId: string, posts: PostRecord[]): Promise<PostRow[]> {
  const isHeld = posts.some((post) => post.user.postingPausedAt && post.status === 'scheduled');
  const expected = isHeld ? await expectedTimes(userId) : undefined;
  return posts.map((post) => toPostRow(post, expected?.get(post.id)));
}

/** The rows of these posts of the account, in the order of the ids. Others are left out. */
export async function postRowsByIds(userId: string, ids: readonly string[]): Promise<PostRow[]> {
  if (ids.length === 0) return [];
  const rows = await findPostRows(userId, { where: { id: { in: [...ids] } } });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return [...new Set(ids)].flatMap((id) => byId.get(id) ?? []);
}

/** For pages that choose posts themselves, such as Home and History. */
export async function findPostRows(
  userId: string,
  { where, ...query }: Pick<Prisma.DeviationFindManyArgs, 'where' | 'orderBy' | 'take'>
): Promise<PostRow[]> {
  const posts = await prisma.deviation.findMany({
    ...query,
    where: { AND: [{ userId }, where ?? {}] },
    select: postRowSelect,
  });
  return toRows(userId, posts);
}

// ---------------------------------------------------------------------------
// The details
// ---------------------------------------------------------------------------

/** Why nobody can change the text of this post now. Null: it can be changed. */
export function editBlock(post: PostRecord): string | null {
  switch (postState(post)) {
    case 'published':
      return 'It is published. Change it on DeviantArt.';
    case 'trash':
      return 'It is in Trash. Restore it first.';
    case 'sending':
      return 'It cannot be changed while it is being sent.';
    case 'waiting_helper':
      if (post.status !== 'draft' && post.status !== 'stashed') {
        return 'Its private copy is being uploaded. Try again in a minute.';
      }
  }
  return mayBeLive(post.files) ? 'It may already be live. Answer that first.' : null;
}

const FILE_STATES = {
  pending: 'waiting',
  started: 'started',
  published: 'published',
  unknown: 'unknown',
  failed: 'failed',
} as const satisfies Record<string, PostFile['state']>;

export const postNotFound = () =>
  new AppError(404, 'This post was not found. It may have been deleted.');

/** Throws a 404 for a post that is not of the account. */
export async function postDetail(userId: string, id: string): Promise<PostDetail> {
  const post = await prisma.deviation.findFirst({
    where: { id, userId },
    select: {
      ...postRowSelect,
      description: true,
      galleryIds: true,
      matureLevel: true,
      allowComments: true,
      allowFreeDownload: true,
      isAiGenerated: true,
      noAi: true,
      addWatermark: true,
      displayResolution: true,
      uploadMode: true,
      retryCount: true,
      files: {
        select: {
          ...postRowSelect.files.select,
          originalFilename: true,
          width: true,
          height: true,
          fileSize: true,
          daUrl: true,
        },
      },
    },
  });
  if (!post) throw postNotFound();

  const [row] = await toRows(userId, [post]);
  const cannotEditReason = editBlock(post);
  return {
    ...row,
    description: post.description ?? '',
    folderIds: post.galleryIds,
    matureLevel: post.matureLevel,
    allowComments: post.allowComments,
    allowDownload: post.allowFreeDownload,
    isAiGenerated: post.isAiGenerated,
    noAi: post.noAi,
    watermark: post.addWatermark,
    displaySize: post.displayResolution,
    onePostPerFile: post.uploadMode === 'multiple',
    tries: post.retryCount,
    fileList: filesInOrder(post.files).map((file) => ({
      id: file.id,
      name: file.originalFilename,
      picture: pictureOf(file, PICTURE_WIDTH),
      original: getPublicUrl(file.storageKey),
      isVideo: file.mimeType.startsWith('video/'),
      width: file.width,
      height: file.height,
      bytes: file.fileSize,
      state: FILE_STATES[file.publishState],
      url: file.daUrl,
    })),
    canEdit: cannotEditReason === null,
    cannotEditReason,
    version: post.updatedAt.toISOString(),
  };
}
