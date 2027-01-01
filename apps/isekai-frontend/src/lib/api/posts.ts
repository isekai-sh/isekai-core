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

import type {
  BatchResult,
  EditInput,
  EditResult,
  KeepInput,
  KeepResult,
  NewPost,
  PostChanges,
  PostCounts,
  PostDetail,
  PostFilter,
  PostIds,
  PostList,
  PostQuery,
  PostRow,
  RemoveInput,
  ScheduleInput,
  ScheduleResult,
  TakenTimes,
  UndoEditInput,
  UndoKeepInput,
} from '@isekai/shared/api';
import { request } from '@/lib/request';
import { json, toQuery } from './query';

const batch = (action: string, ids: string[]) =>
  request<BatchResult>(`/posts/${action}`, json('POST', { ids }));

/**
 * The requests themselves, with at most MAX_BATCH ids each. Pages change posts through
 * `usePostActions`, which splits, refreshes and reports.
 */
export const posts = {
  list: (query: PostQuery) => request<PostList>(`/posts${toQuery({ ...query })}`),
  /** At most MAX_IDS_IN_QUERY. Those that are gone are left out. */
  byIds: (ids: string[]) => request<PostList>(`/posts${toQuery({ ids })}`),
  ids: (filter: PostFilter) => request<PostIds>(`/posts/ids${toQuery({ ...filter })}`),
  counts: () => request<PostCounts>('/posts/counts'),
  times: (from: string, to: string) => request<TakenTimes>(`/posts/times${toQuery({ from, to })}`),
  get: (id: string) => request<PostDetail>(`/posts/${id}`),
  save: (id: string, changes: PostChanges) =>
    request<PostDetail>(`/posts/${id}`, json('PATCH', changes)),
  create: (post: NewPost) => request<PostDetail>('/posts', json('POST', post)),

  keep: (input: KeepInput) => request<KeepResult>('/posts/keep', json('POST', input)),
  undoKeep: (input: UndoKeepInput) => request<BatchResult>('/posts/undo-keep', json('POST', input)),
  reject: (ids: string[]) => batch('reject', ids),
  restore: (ids: string[]) => batch('restore', ids),
  edit: (input: EditInput) => request<EditResult>('/posts/edit', json('POST', input)),
  undoEdit: (input: UndoEditInput) => request<BatchResult>('/posts/undo-edit', json('POST', input)),
  schedule: (input: ScheduleInput) =>
    request<ScheduleResult>('/posts/schedule', json('POST', input)),
  unschedule: (ids: string[]) =>
    request<ScheduleResult>('/posts/unschedule', json('POST', { ids })),
  publish: (ids: string[]) => batch('publish', ids),
  toReady: (ids: string[]) => batch('to-ready', ids),
  remove: (input: RemoveInput) => request<BatchResult>('/posts/remove', json('POST', input)),
  retrySubscriber: (id: string) => request<PostRow>(`/posts/${id}/retry-subscriber`, json('POST')),

  // The answers for a post that may already be live. They send the post of the old routes, so
  // read it again afterwards.
  confirmLive: (id: string, answer: { url: string; fileId: string }) =>
    request<unknown>(`/deviations/${id}/confirm-live`, json('POST', answer)),
  publishAgain: (id: string, fileId: string) =>
    request<unknown>(`/deviations/${id}/publish-again`, json('POST', { fileId })),
  reorderFiles: (id: string, fileIds: string[]) =>
    request<unknown>(`/deviations/${id}/files/reorder`, json('PATCH', { fileIds })),
};
