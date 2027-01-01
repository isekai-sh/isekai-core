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

import type { ApiErrorCode, Page } from './common.js';
import type { PauseState } from './coming-up.js';
import type { SaleState } from './sales.js';

export const TABS = ['review', 'ready', 'coming', 'published', 'failed', 'trash'] as const;
export type Tab = (typeof TABS)[number];

export type PostState =
  | 'review'
  | 'ready'
  | 'scheduled'
  | 'sending'
  | 'waiting_helper'
  | 'published'
  | 'failed'
  | 'trash';

/** The one tab that shows a post in this state. */
export const TAB_OF_STATE = {
  review: 'review',
  ready: 'ready',
  scheduled: 'coming',
  sending: 'coming',
  waiting_helper: 'coming',
  published: 'published',
  failed: 'failed',
  trash: 'trash',
} as const satisfies Record<PostState, Tab>;

export interface PostProblem {
  text: string;
  /** `edit`: DeviantArt refused the content. `answer`: it may already be live. */
  fix: 'retry' | 'edit' | 'answer' | 'reconnect' | 'wait';
  field?: 'title' | 'tags' | 'description' | 'file';
  /** Posts with the same group failed for the same cause */
  group: string;
  at: string;
}

/** What the visual check of a generator said about the image. */
export interface QualityCheck {
  passed: boolean;
  reasons: string[];
}

/** A post in any list. Times are ISO strings in UTC. */
export interface PostRow {
  id: string;
  title: string;
  state: PostState;
  /** 400 px WebP. Kept after publishing. */
  picture: string | null;
  /** 1200 px. Null once published. */
  largePicture: string | null;
  files: number;
  isMature: boolean;
  tags: string[];
  /** Who chose its time */
  by:
    | { type: 'you' }
    | { type: 'automation'; id: string; name: string }
    | { type: 'agent'; name: string }
    | null;
  addedAt: string;
  keptAt: string | null;
  /** The two are equal unless there is a random delay. */
  goesOutAt: string | null;
  goesOutBy: string | null;
  /** While posting is paused: when it would go out */
  expectedAt: string | null;
  publishedAt: string | null;
  url: string | null;
  /** Null: everyone */
  audience: { tiers: string[] } | null;
  lookedAt: boolean;
  privateCopy: boolean;
  inSales: SaleState | null;
  trashUntil: string | null;
  /** Null: nothing has checked it */
  check: QualityCheck | null;
  problem: PostProblem | null;
}

export interface PostFile {
  id: string;
  name: string;
  picture: string | null;
  /** The file as it was added. Null once it is removed after publishing. */
  original: string | null;
  isVideo: boolean;
  width: number | null;
  height: number | null;
  bytes: number;
  /** `started` and `unknown`: this file may be live */
  state: 'waiting' | 'started' | 'published' | 'unknown' | 'failed';
  url: string | null;
}

export interface PostDetail extends PostRow {
  description: string;
  folderIds: string[];
  matureLevel: 'moderate' | 'strict' | null;
  allowComments: boolean;
  allowDownload: boolean;
  isAiGenerated: boolean;
  noAi: boolean;
  watermark: boolean;
  /** 0 is the original size, 1 to 8 are the sizes of DeviantArt up to 1920 px */
  displaySize: number;
  /** Every file becomes its own post on DeviantArt */
  onePostPerFile: boolean;
  tries: number;
  fileList: PostFile[];
  canEdit: boolean;
  cannotEditReason: string | null;
  /** Send it back with PATCH. Somebody else saved in between if it is no longer the same. */
  version: string;
}

/** The fields of a post that people write. */
export type PostText = Pick<
  PostDetail,
  | 'title'
  | 'description'
  | 'tags'
  | 'folderIds'
  | 'isMature'
  | 'matureLevel'
  | 'allowComments'
  | 'allowDownload'
  | 'isAiGenerated'
  | 'noAi'
  | 'watermark'
  | 'displaySize'
  | 'onePostPerFile'
>;

/** PATCH /posts/:id -> PostDetail, or 409 `changed` with the current one in `post` */
export type PostChanges = Partial<PostText> & { version: string };

/** The filter of GET /posts and GET /posts/ids */
export interface PostFilter {
  /** Left out: all states */
  tab?: Tab;
  /** Words. The title or a tag contains each of them, without case. */
  q?: string;
  /** Not looked at yet */
  unchecked?: boolean;
  /** Private on DeviantArt */
  private?: boolean;
  /** Id of one upload */
  upload?: string;
  /** Id of an automation */
  automation?: string;
}

/**
 * GET /posts -> PostList. Sorted by the date of the tab: added, kept or added, goes out,
 * published, failed, trashed. Without `sort`, Coming up starts with the next one to go out and
 * every other tab with the newest.
 */
export interface PostQuery extends PostFilter {
  sort?: 'newest' | 'oldest';
  cursor?: string;
  /** Only what comes before this post in the list: its id */
  newerThan?: string;
  limit?: number;
}
/** GET /posts?ids=a,b returns these posts, at most this many, and takes no other parameter. */
export const MAX_IDS_IN_QUERY = 200;

export type PostList = Page<PostRow> & { total: number };

/** GET /posts/ids. `cut`: there are more than MAX_POST_IDS */
export interface PostIds {
  ids: string[];
  cut: boolean;
}
export const MAX_POST_IDS = 5000;

/** GET /posts/counts */
export type PostCounts = Record<Tab, { total: number; newest: string | null }> & {
  /** Ready posts nobody has looked at */
  unchecked: number;
  paused: PauseState | null;
  /** Automations that are on and cannot post */
  blockedAutomations: number;
};

/** POST /posts -> PostDetail. Its files follow through /uploads. */
export interface NewPost {
  title: string;
  tags?: string[];
  folderIds?: string[];
  description?: string;
  onePostPerFile?: boolean;
  destination: 'ready' | 'review';
  /** One id for everything added together, chosen by the browser */
  uploadId: string;
}

export interface RefusedPost {
  id: string;
  title: string | null;
  reason: string;
  code?: ApiErrorCode;
}

/** The answer of every batch. It is a 200, also if all posts were refused. */
export interface BatchResult {
  posts: PostRow[];
  refused: RefusedPost[];
}

export interface PostIdsInput {
  ids: string[];
}
/** POST /posts/keep: Review to Ready, or marks a Ready one as looked at */
export interface KeepInput extends PostIdsInput {
  addTags?: string[];
}
/** What a post was before it was kept. POST /posts/undo-keep takes it back -> BatchResult */
export interface KeptBefore {
  id: string;
  state: 'review' | 'ready';
  lookedAt: boolean;
  tags: string[];
}
export type KeepResult = BatchResult & { before: KeptBefore[] };
export interface UndoKeepInput {
  items: KeptBefore[];
}
/** POST /posts/edit */
export interface EditInput extends PostIdsInput {
  addTags?: string[];
  removeTags?: string[];
  folderIds?: string[];
  description?: string;
}
/** The text of a post before an edit. POST /posts/undo-edit takes it back -> BatchResult */
export type EditedBefore = Pick<PostDetail, 'id' | 'tags' | 'folderIds' | 'description'>;
export type EditResult = BatchResult & { before: EditedBefore[] };
export interface UndoEditInput {
  items: EditedBefore[];
}
/** POST /posts/schedule: any future minute, up to MAX_DAYS_AHEAD */
export interface ScheduleInput {
  items: { id: string; at: string }[];
}
export const MAX_DAYS_AHEAD = 365;
/** Of /posts/schedule and /posts/unschedule. `at` is null for a post that had no time. */
export type ScheduleResult = BatchResult & { before: { id: string; at: string | null }[] };
/** POST /posts/remove -> BatchResult, with the deleted posts as they were */
export interface RemoveInput extends PostIdsInput {
  /** Only with one post: the person was warned that it may be live */
  mayBeLive?: boolean;
}

/** GET /posts/times?from=&to= : scheduled posts and planned runs */
export interface TakenTimes {
  times: string[];
}
