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

/** Everything the app does with posts. The contract is in packages/shared/src/api/posts.ts. */
import { Router, type Request } from 'express';
import {
  MAX_BATCH,
  MAX_IDS_IN_QUERY,
  MAX_PAGE_SIZE,
  TABS,
  type EditInput,
  type KeepInput,
  type NewPost,
  type PostChanges,
  type PostIdsInput,
  type PostList,
  type RemoveInput,
  type ScheduleInput,
  type UndoEditInput,
  type UndoKeepInput,
} from '@isekai/shared/api';
import { z } from 'zod';
import { prisma } from '../db/index.js';
import { takenTimes } from '../lib/forecast.js';
import {
  countWithoutTime,
  editPosts,
  keepPosts,
  movePostsToReady,
  publishPosts,
  rejectPosts,
  removePosts,
  restorePosts,
  retryForSubscribers,
  savePost,
  schedulePosts,
  undoEdit,
  undoKeep,
  uniqueTags,
  unschedulePosts,
} from '../lib/post-actions.js';
import { countTabs, listPostIds, listPosts } from '../lib/post-list.js';
import { postDetail, postRowsByIds } from '../lib/post-row.js';
import { AppError } from '../middleware/error.js';
import { limitPosts } from '../middleware/rate-limit.js';

const router = Router();
const MAX_DAYS_OF_TIMES = 400;

// ---------------------------------------------------------------------------
// What comes in
// ---------------------------------------------------------------------------

/** Postgres cannot hold a NUL. */
const text = (maxLength: number) =>
  z
    .string()
    .max(maxLength, `At most ${maxLength} characters`)
    .refine((value) => !value.includes('\0'), 'Has a character that cannot be saved');
const id = text(100).pipe(z.string().min(1));
const title = text(200)
  .transform((value) => value.trim())
  .pipe(z.string().min(1, 'Enter a title'));
const description = text(60_000);
const tags = z
  .array(text(200).transform((tag) => tag.trim()))
  .max(500)
  .transform((all) => uniqueTags(all.filter(Boolean)));
const folderIds = z.array(id).max(100);
const time = z.string().datetime({ offset: true, message: 'Not a time' });
/** "1" in a query */
const flag = z.enum(['1', 'true', '0', 'false']).transform((value) => /^(1|true)$/.test(value));

const batchOf = <T extends z.ZodTypeAny>(item: T, idOf: (item: z.output<T>) => string) =>
  z
    .array(item)
    .min(1, 'Choose at least one post')
    .max(MAX_BATCH, `At most ${MAX_BATCH} posts`)
    .refine((all) => new Set(all.map(idOf)).size === all.length, 'A post is in here twice');
const ids = batchOf(id, (value) => value);
const idsSchema = z.object({ ids });

const filterSchema = z.object({
  tab: z.enum(TABS).optional(),
  q: text(200).optional(),
  unchecked: flag.optional(),
  private: flag.optional(),
  upload: id.optional(),
  automation: id.optional(),
  sort: z.enum(['newest', 'oldest']).optional(),
});
const listSchema = filterSchema.extend({
  cursor: z.string().max(1000).optional(),
  newerThan: id.optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).optional(),
});
const byIdsSchema = z.object({
  ids: z
    .string()
    .transform((value) => value.split(',').filter(Boolean))
    .pipe(z.array(id).max(MAX_IDS_IN_QUERY, `At most ${MAX_IDS_IN_QUERY} posts`)),
});

const postText = z.object({
  title,
  description,
  tags,
  folderIds,
  isMature: z.boolean(),
  matureLevel: z.enum(['moderate', 'strict']).nullable(),
  allowComments: z.boolean(),
  allowDownload: z.boolean(),
  isAiGenerated: z.boolean(),
  noAi: z.boolean(),
  watermark: z.boolean(),
  displaySize: z.number().int().min(0).max(8),
  onePostPerFile: z.boolean(),
});
const changesSchema = postText.partial().extend({ version: time });
const newPostSchema = z.object({
  title,
  tags: tags.optional(),
  folderIds: folderIds.optional(),
  description: description.optional(),
  onePostPerFile: z.boolean().optional(),
  destination: z.enum(['ready', 'review']),
  uploadId: id,
});

const keepSchema = idsSchema.extend({ addTags: tags.optional() });
const undoKeepSchema = z.object({
  items: batchOf(
    z.object({ id, state: z.enum(['review', 'ready']), lookedAt: z.boolean(), tags }),
    (item) => item.id
  ),
});
const editSchema = idsSchema.extend({
  addTags: tags.optional(),
  removeTags: tags.optional(),
  folderIds: folderIds.optional(),
  description: description.optional(),
});
const undoEditSchema = z.object({
  items: batchOf(z.object({ id, tags, folderIds, description }), (item) => item.id),
});
const scheduleSchema = z.object({
  items: batchOf(z.object({ id, at: time }), (item) => item.id),
});
const removeSchema = idsSchema.extend({ mayBeLive: z.boolean().optional() });
const timesSchema = z
  .object({ from: time, to: time })
  .refine(({ from, to }) => Date.parse(to) >= Date.parse(from), {
    message: 'Ends before it starts',
    path: ['to'],
  })
  .refine(
    ({ from, to }) => Date.parse(to) - Date.parse(from) <= MAX_DAYS_OF_TIMES * 24 * 60 * 60 * 1000,
    { message: `At most ${MAX_DAYS_OF_TIMES} days`, path: ['to'] }
  );

/** The schemas say the same as the contract, which the compiler cannot see without strict mode. */
const read = <T>(schema: z.ZodTypeAny, value: unknown) => schema.parse(value) as T;

/**
 * Run work on one post. If it belongs to another account that is signed in to the same session,
 * the app can open it there. Nobody else learns that it exists.
 */
async function withOwnPost<T>(req: Request, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof AppError) || error.statusCode !== 404) throw error;
    const session = req.session as unknown as { accounts?: { userId: string }[] } | undefined;
    const others = (session?.accounts ?? [])
      .map(({ userId }) => userId)
      .filter((userId) => userId !== req.user!.id);
    if (others.length === 0) throw error;
    const post = await prisma.deviation.findFirst({
      where: { id: req.params.id, userId: { in: others } },
      select: { userId: true, user: { select: { username: true } } },
    });
    if (!post) throw error;
    throw new AppError(409, `This post belongs to ${post.user.username}.`, {
      code: 'other_account',
      accountId: post.userId,
    });
  }
}

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------

router.get('/', async (req, res) => {
  const userId = req.user!.id;
  if (req.query.ids !== undefined) {
    const items = await postRowsByIds(userId, byIdsSchema.parse(req.query).ids);
    return res.json({ items, next: null, total: items.length } satisfies PostList);
  }
  res.json(await listPosts(userId, listSchema.parse(req.query)));
});

router.get('/ids', async (req, res) => {
  res.json(await listPostIds(req.user!.id, filterSchema.parse(req.query)));
});

router.get('/counts', async (req, res) => {
  res.json(await countTabs(req.user!.id));
});

router.get('/times', async (req, res) => {
  const { from, to } = timesSchema.parse(req.query);
  const times = await takenTimes(req.user!.id, new Date(from), new Date(to));
  res.json({ times: times.map((at) => at.toISOString()) });
});

// ---------------------------------------------------------------------------
// One post
// ---------------------------------------------------------------------------

router.post('/', async (req, res) => {
  const userId = req.user!.id;
  const post = read<NewPost>(newPostSchema, req.body);
  const isReady = post.destination === 'ready';
  const { id } = await prisma.deviation.create({
    data: {
      userId,
      title: post.title,
      description: post.description || null,
      tags: post.tags ?? [],
      galleryIds: post.folderIds ?? [],
      uploadMode: post.onePostPerFile ? 'multiple' : 'single',
      uploadBatchId: post.uploadId,
      status: isReady ? 'draft' : 'review',
      ingestSource: isReady ? 'manual' : 'manual_review',
      curationStatus: 'curated',
      curatedAt: isReady ? new Date() : null,
    },
    select: { id: true },
  });
  res.status(201).json(await postDetail(userId, id));
});

router.get('/:id', async (req, res) => {
  res.json(await withOwnPost(req, () => postDetail(req.user!.id, req.params.id)));
});

router.patch('/:id', async (req, res) => {
  const changes = read<PostChanges>(changesSchema, req.body);
  res.json(await withOwnPost(req, () => savePost(req.user!.id, req.params.id, changes)));
});

router.post('/:id/retry-subscriber', async (req, res) => {
  const userId = req.user!.id;
  await limitPosts(userId);
  res.json(await withOwnPost(req, () => retryForSubscribers(userId, req.params.id)));
});

// ---------------------------------------------------------------------------
// Several posts. Each answers 200 with what changed and what was refused.
// ---------------------------------------------------------------------------

router.post('/keep', async (req, res) => {
  res.json(await keepPosts(req.user!.id, read<KeepInput>(keepSchema, req.body)));
});

router.post('/undo-keep', async (req, res) => {
  res.json(await undoKeep(req.user!.id, read<UndoKeepInput>(undoKeepSchema, req.body).items));
});

router.post('/edit', async (req, res) => {
  res.json(await editPosts(req.user!.id, read<EditInput>(editSchema, req.body)));
});

router.post('/undo-edit', async (req, res) => {
  res.json(await undoEdit(req.user!.id, read<UndoEditInput>(undoEditSchema, req.body).items));
});

router.post('/schedule', async (req, res) => {
  const userId = req.user!.id;
  const input = read<ScheduleInput>(scheduleSchema, req.body);
  // Moving posts is not counted, so that an Undo always fits
  const newJobs = await countWithoutTime(
    userId,
    input.items.map((item) => item.id)
  );
  await limitPosts(userId, newJobs);
  res.json(await schedulePosts(userId, input));
});

router.post('/publish', async (req, res) => {
  const userId = req.user!.id;
  const input = read<PostIdsInput>(idsSchema, req.body);
  await limitPosts(userId, input.ids.length);
  res.json(await publishPosts(userId, input));
});

router.post('/remove', async (req, res) => {
  res.json(await removePosts(req.user!.id, read<RemoveInput>(removeSchema, req.body)));
});

const SIMPLE_ACTIONS: Record<string, (userId: string, input: PostIdsInput) => Promise<unknown>> = {
  '/reject': rejectPosts,
  '/restore': restorePosts,
  '/unschedule': unschedulePosts,
  '/to-ready': movePostsToReady,
};
for (const [path, act] of Object.entries(SIMPLE_ACTIONS)) {
  router.post(path, async (req, res) => {
    res.json(await act(req.user!.id, read<PostIdsInput>(idsSchema, req.body)));
  });
}

export { router as postsRouter };
