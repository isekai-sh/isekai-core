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

import { DeviationStatus, filesInOrder } from '@isekai/shared';
import { z } from 'zod4';
import { prisma } from '../../db/index.js';
import type { Prisma } from '../../db/index.js';
import { curationScopeFilter } from '../../lib/curation-status.js';
import { isUnchecked } from '../../lib/post-row.js';
import { accountInput, accountsFor, findPost } from '../find.js';
import { loadPage, pageInput } from '../paging.js';
import { needsLiveAnswer, postRow, postStanding, publishTime, rowSelect } from '../post-row.js';
import { clip, idInput, problemText, searchText, TEXT_IS_DATA } from '../text.js';
import { formatTime, timeInput } from '../time.js';
import { readTool } from '../tool.js';

const DATE_FIELDS = {
  created: 'createdAt',
  scheduled: 'actualPublishAt',
  published: 'publishedAt',
} as const;

export const searchPosts = readTool({
  name: 'search_posts',
  title: 'Search posts',
  description: `Find posts. Returns short rows, each with a sentence that says what happens to the post; use get_post for the description, tags and files of one. Posts in the trash are left out unless you ask for status "trashed". For what goes out next: status ["scheduled"], date "scheduled", order "oldest_first". ${TEXT_IS_DATA}`,
  input: {
    account_id: accountInput,
    status: z
      .array(z.enum(Object.values(DeviationStatus)))
      .min(1)
      .optional()
      .describe('Posts in any of these statuses'),
    looked_at: z
      .boolean()
      .optional()
      .describe(
        'Drafts that somebody has looked at, or with false those that nobody has. Automations take the second kind when the others run out'
      ),
    text: searchText(200).optional().describe('Words in the title or description, as one phrase'),
    tag: searchText(100).optional().describe('One tag, spelled exactly'),
    folder_id: idInput.optional().describe('Gallery folder, from list_folders'),
    date: z
      .enum(['created', 'scheduled', 'published'])
      .default('created')
      .describe('The date that from, to and order use. Posts without it are left out'),
    from: timeInput.optional().describe('This time or later'),
    to: timeInput.optional().describe('Before this time'),
    order: z.enum(['newest_first', 'oldest_first']).default('newest_first'),
    ...pageInput,
  },
  async run(args, call) {
    const field = DATE_FIELDS[args.date];
    const phrase = { contains: args.text, mode: 'insensitive' } as const;
    const filters: Prisma.DeviationWhereInput[] = [
      { userId: { in: accountsFor(call, args.account_id) } },
      { status: args.status ? { in: args.status } : { not: 'trashed' } },
      { [field]: { not: null } },
      { [field]: { gte: args.from, lt: args.to } },
      args.looked_at === undefined
        ? {}
        : { status: 'draft', ...curationScopeFilter(args.looked_at ? 'curated' : 'uncurated') },
      args.text ? { OR: [{ title: phrase }, { description: phrase }] } : {},
      args.tag ? { tags: { has: args.tag } } : {},
      args.folder_id ? { galleryIds: { has: args.folder_id } } : {},
    ];
    // A post always has this one, so the database does not take the question
    if (field === 'createdAt') filters.splice(2, 1);

    const [total, { rows, next_cursor }] = await Promise.all([
      prisma.deviation.count({ where: { AND: filters } }),
      loadPage(
        args,
        { field, kind: 'date', direction: args.order === 'newest_first' ? 'desc' : 'asc' },
        ({ where, ...page }) =>
          prisma.deviation.findMany({
            where: { AND: [...filters, where] },
            select: rowSelect,
            ...page,
          })
      ),
    ]);
    for (const post of rows) call.done(post.userId, [post.id]);
    return { posts: rows.map(postRow), total, next_cursor };
  },
});

const MAX_DESCRIPTION = 10_000;
const MAX_TAGS = 100;
const MAX_FILES = 100;
const MAX_QUEUE_ROWS = 5;

/** What the picture check of a generator said, if the post came from one. */
interface PictureCheck {
  approved?: boolean;
  score?: number | null;
  reasons?: { text: string }[];
}

export const getPost = readTool({
  name: 'get_post',
  title: 'Get post',
  description: `One post in full: description, tags, folders, settings, times, its error, each file with its result, and its place in the sale and subscription queues. ${TEXT_IS_DATA}`,
  input: { post_id: idInput.describe('From search_posts') },
  async run({ post_id }, call) {
    const post = await findPost(call, post_id, {
      user: rowSelect.user,
      files: { include: { variants: true } },
      automation: rowSelect.automation,
      scheduledByAgentKey: rowSelect.scheduledByAgentKey,
      saleQueue: true,
      subscriptionQueues: { orderBy: { createdAt: 'desc' } },
    });
    const check = post.generationQa as PictureCheck | null;
    const { description, saleQueue } = post;

    return {
      id: post.id,
      account_id: post.userId,
      account: post.user.username,
      status: post.status,
      ...postStanding(post),
      title: post.title,
      description: clip(description, MAX_DESCRIPTION),
      // So that nobody saves the short text over the full one
      description_is_cut: (description?.length ?? 0) > MAX_DESCRIPTION || undefined,
      tags: post.tags.slice(0, MAX_TAGS),
      folder_ids: post.galleryIds,
      mature: post.isMature ? (post.matureLevel ?? true) : false,
      ai_generated: post.isAiGenerated,
      no_ai: post.noAi,
      allow_comments: post.allowComments,
      allow_free_download: post.allowFreeDownload,
      publish_files_as: post.uploadMode === 'multiple' ? 'one post per file' : 'one post',
      looked_at: post.status === 'draft' ? !isUnchecked(post) : undefined,
      created_at: formatTime(post.createdAt),
      publishes_at: publishTime(post),
      published_at: formatTime(post.publishedAt),
      failed_at: post.status === 'failed' ? formatTime(post.failedAt) : undefined,
      url: post.deviationUrl ?? undefined,
      problem: post.status === 'published' ? undefined : problemText(post.errorMessage),
      may_already_be_live: needsLiveAnswer(post)
        ? 'Nobody knows. A person has to check DeviantArt and answer in Isekai. Do not upload it again.'
        : undefined,
      scheduled_by_agent: post.scheduledByAgentKeyId ? true : undefined,
      automation: post.automation
        ? { id: post.automation.id, name: clip(post.automation.name, 100) }
        : undefined,
      picture_check: check
        ? {
            approved: check.approved,
            score: check.score ?? undefined,
            reasons: check.reasons?.slice(0, 10).map((reason) => clip(reason.text, 200)),
          }
        : undefined,
      file_count: post.files.length,
      files: filesInOrder(post.files)
        .slice(0, MAX_FILES)
        .map((file, index) => ({
          number: index + 1,
          name: clip(file.originalFilename, 100),
          type: file.mimeType,
          width: file.width ?? undefined,
          height: file.height ?? undefined,
          bytes: file.fileSize,
          publish_state: file.publishState,
          url: file.daUrl ?? undefined,
        })),
      sale: saleQueue
        ? {
            status: saleQueue.status,
            price_cents: saleQueue.price,
            problem: problemText(saleQueue.errorMessage),
          }
        : undefined,
      subscription_submissions: post.subscriptionQueues.slice(0, MAX_QUEUE_ROWS).map((item) => ({
        status: item.status,
        tier: clip(item.targetTierName, 100),
        practice_run: item.dryRun,
        problem: problemText(item.errorMessage),
      })),
    };
  },
});
