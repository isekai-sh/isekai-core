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

import { NO_FILE_MAY_BE_LIVE } from '@isekai/shared';
import { z } from 'zod4';
import { prisma } from '../../db/index.js';
import {
  approveReviewed,
  keepDrafts,
  moveToTrash,
  restoreFromTrash,
} from '../../lib/curation-actions.js';
import { editPost, type PostChanges } from '../../lib/edit-post.js';
import { AppError } from '../../middleware/error.js';
import {
  forEachPost,
  justChanged,
  MAX_POSTS,
  postIdsInput,
  refuseMayBeLive,
  wrongStatus,
} from '../batch.js';
import { idInput, plainText } from '../text.js';
import { agentEarliest } from '../time.js';
import { writeTool } from '../tool.js';

/** The fields that agents can set, also for a new draft. */
export const postFields = {
  title: plainText(200).trim().min(1).optional().describe('Title of the post'),
  description: plainText(50_000).optional().describe('Replaces the whole text'),
  tags: z.array(plainText(100).trim().min(1)).max(100).optional().describe('Replaces all tags'),
  folder_ids: z
    .array(idInput)
    .max(50)
    .optional()
    .describe('From list_folders. Replaces all folders'),
  mature: z.enum(['no', 'moderate', 'strict']).optional(),
  ai_generated: z.boolean().optional().describe('Made with AI'),
  no_ai: z.boolean().optional().describe('Ask others not to train AI with it'),
};
type PostFields = z.output<z.ZodObject<typeof postFields>>;

/** The same fields with the names of the database. Those that were not given stay undefined. */
export function toChanges(fields: PostFields): PostChanges {
  const { mature } = fields;
  return {
    title: fields.title,
    description: fields.description,
    tags: fields.tags,
    galleryIds: fields.folder_ids,
    isMature: mature === undefined ? undefined : mature !== 'no',
    matureLevel: mature === 'no' ? null : mature,
    isAiGenerated: fields.ai_generated,
    noAi: fields.no_ai,
  };
}

export const updatePosts = writeTool({
  name: 'update_posts',
  title: 'Edit posts',
  description:
    'Change the title, description, tags, folders, maturity and AI flags of posts that are not published. Only the fields you give change. Posts that go out within the hour are refused.',
  permission: 'edit',
  destructive: true,
  idempotent: true,
  input: {
    posts: z
      .array(z.strictObject({ post_id: idInput, ...postFields }))
      .min(1)
      .max(MAX_POSTS)
      .describe('Each post once, with its own changes'),
  },
  async run({ posts }, call) {
    const fieldsOf = new Map(posts.map(({ post_id, ...fields }) => [post_id, fields]));
    if (fieldsOf.size < posts.length) throw new AppError(400, 'Name each post only once.');

    return forEachPost(call, 'update_posts', [...fieldsOf.keys()], async (post) => {
      if (!['review', 'draft', 'failed', 'scheduled'].includes(post.status)) {
        throw wrongStatus(post, 'a post that is not published or in the trash');
      }
      refuseMayBeLive(post);
      const changes = toChanges(fieldsOf.get(post.id)!);
      if (Object.values(changes).every((value) => value === undefined)) {
        throw new AppError(400, 'Say what to change.');
      }

      // One that a person approved can wait for another try, and has to go out as it was
      const isScheduled = post.status === 'scheduled';
      if (isScheduled && post.actualPublishAt! <= agentEarliest()) {
        throw new AppError(
          409,
          'This post goes out within the hour, so only a person can change it now.'
        );
      }
      await editPost(post, changes, isScheduled ? { actualPublishAt: post.actualPublishAt } : {});
      return { status: post.status, updated: true };
    });
  },
});

export const reviewPosts = writeTool({
  name: 'review_posts',
  title: 'Review images',
  description:
    'Decide about images that wait for review (status "review"). Approved ones become drafts, which automations may publish. Rejected ones go to the trash, and organize_drafts can restore them for some days. Look at them with view_image first.',
  permission: 'edit',
  destructive: true,
  idempotent: true,
  input: { post_ids: postIdsInput, decision: z.enum(['approve', 'reject']) },
  run: ({ post_ids, decision }, call) =>
    forEachPost(call, 'review_posts', post_ids, async (post) => {
      if (post.status !== 'review') throw wrongStatus(post, 'an image in review');
      const target = { userId: post.userId, postIds: [post.id] };
      const changed =
        decision === 'approve'
          ? await approveReviewed(target)
          : await prisma.$transaction((tx) => moveToTrash(tx, { ...target, from: 'review' }));
      if (changed.length === 0) throw justChanged();
      return { status: decision === 'approve' ? 'draft' : 'trashed' };
    }),
});

export const organizeDrafts = writeTool({
  name: 'organize_drafts',
  title: 'Organize drafts',
  description:
    '"keep" marks drafts as looked at. "trash" moves drafts to the trash, which is emptied after some days. "restore" puts posts from the trash back where they were: drafts, or images in review.',
  permission: 'edit',
  destructive: true,
  idempotent: true,
  input: { post_ids: postIdsInput, action: z.enum(['keep', 'trash', 'restore']) },
  run: ({ post_ids, action }, call) =>
    forEachPost(call, 'organize_drafts', post_ids, async (post) => {
      const target = { userId: post.userId, postIds: [post.id] };
      if (action === 'restore') {
        if (post.status !== 'trashed') throw wrongStatus(post, 'a post in the trash');
        const [restored] = await prisma.$transaction((tx) => restoreFromTrash(tx, target));
        if (!restored) throw justChanged();
        return { status: restored.status };
      }

      if (post.status !== 'draft') throw wrongStatus(post, 'a draft');
      if (action === 'keep') {
        if ((await keepDrafts(target)).length === 0) throw justChanged();
        return { status: 'draft', kept: true };
      }
      // If it turns out not to be live, Isekai has the only original
      refuseMayBeLive(post);
      const moved = await prisma.$transaction((tx) =>
        moveToTrash(tx, { ...target, from: 'draft', also: NO_FILE_MAY_BE_LIVE })
      );
      if (moved.length === 0) throw justChanged();
      return { status: 'trashed' };
    }),
});
