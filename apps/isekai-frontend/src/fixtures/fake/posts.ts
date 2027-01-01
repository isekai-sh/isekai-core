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
  MAX_BATCH,
  MAX_DAYS_AHEAD,
  MAX_IDS_IN_QUERY,
  MAX_POST_IDS,
  PAGE_SIZE,
  TABS,
  TAB_OF_STATE,
  type BatchResult,
  type PostCounts,
  type PostDetail,
  type PostRow,
  type RefusedPost,
  type Tab,
} from '@isekai/shared/api';
import { aPostDetail, inDays, toRow } from '../rows';
import type { AccountData } from '../world';
import { pauseOf } from './home';
import { FakeError, notFound, type Context, type Routes } from './server';

const SENDING_TAKES_MS = 5_000;

/** What was sent a moment ago is live now. */
function settle({ posts }: AccountData, now: Date): void {
  for (const post of posts) {
    if (post.state !== 'sending' || !post.goesOutAt) continue;
    if (now.getTime() - Date.parse(post.goesOutAt) < SENDING_TAKES_MS) continue;
    Object.assign(post, {
      state: 'published',
      publishedAt: now.toISOString(),
      largePicture: null,
      url: `https://www.deviantart.com/example/art/${post.id}`,
      canEdit: false,
      cannotEditReason: 'It is published. Change it on DeviantArt.',
    });
  }
}

const dateOf = (post: PostRow, tab: Tab | undefined): string =>
  (tab === 'coming' && post.goesOutAt) ||
  (tab === 'published' && post.publishedAt) ||
  (tab === 'failed' && post.problem?.at) ||
  (tab === 'ready' && post.keptAt) ||
  (tab === 'trash' && post.trashUntil) ||
  post.addedAt;

/** The posts of a filter, in order */
function matching({ data, query, now }: Context): PostDetail[] {
  settle(data, now);
  const tab = (query.get('tab') ?? undefined) as Tab | undefined;
  const words = (query.get('q') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const automation = query.get('automation');
  const posts = data.posts.filter(
    (post) =>
      (!tab || TAB_OF_STATE[post.state] === tab) &&
      words.every((word) =>
        [post.title, ...post.tags].some((text) => text.toLowerCase().includes(word))
      ) &&
      (!query.get('unchecked') || !post.lookedAt) &&
      (!query.get('private') || post.privateCopy) &&
      (!query.get('upload') || data.uploads.get(post.id) === query.get('upload')) &&
      (!automation || (post.by?.type === 'automation' && post.by.id === automation))
  );
  const sort = query.get('sort') ?? (tab === 'coming' ? 'oldest' : 'newest');
  const direction = sort === 'oldest' ? 1 : -1;
  return posts.sort(
    (a, b) => direction * (dateOf(a, tab).localeCompare(dateOf(b, tab)) || a.id.localeCompare(b.id))
  );
}

function one({ data, params, world, now }: Context): PostDetail {
  settle(data, now);
  const post = data.posts.find(({ id }) => id === params.id);
  if (post) return post;
  const other = world.accounts.find(({ posts }) => posts.some(({ id }) => id === params.id));
  if (!other || world.signedOut.has(other.account.id)) throw notFound();
  throw new FakeError(409, `This post is of ${other.account.username}.`, {
    code: 'other_account',
    accountId: other.account.id,
  });
}

/** Changes each post, or refuses it with what `change` returns. */
function batch(
  { data, body }: Context,
  change: (post: PostDetail) => string | void,
  ids: string[] = body.ids
): BatchResult {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_BATCH) {
    throw new FakeError(400, `Send 1 to ${MAX_BATCH} posts`, { fields: { ids: 'Wrong number' } });
  }
  const posts: PostRow[] = [];
  const refused: RefusedPost[] = [];
  for (const id of ids) {
    const post = data.posts.find((candidate) => candidate.id === id);
    const reason = post ? change(post) : 'It was deleted';
    if (post && !reason) {
      post.version = String(Number(post.version) + 1);
      posts.push(toRow(post));
    } else {
      refused.push({ id, title: post?.title ?? null, reason: reason as string });
    }
  }
  return { posts, refused };
}

const noTime = { goesOutAt: null, goesOutBy: null, by: null, problem: null };
const SCHEDULABLE = ['ready', 'scheduled', 'failed'];
const isUncertain = (post: PostDetail) => post.problem?.fix === 'answer';

function publish(context: Context): BatchResult {
  const { data, now } = context;
  if (data.pausedSince) {
    throw new FakeError(409, 'Posting is paused. Resume it first.', { code: 'posting_paused' });
  }
  return batch(context, (post) => {
    if (isUncertain(post)) return 'It may already be live. Answer that first.';
    if (!SCHEDULABLE.includes(post.state)) return 'It cannot be published now';
    const at = now.toISOString();
    Object.assign(post, { ...noTime, state: 'sending', by: { type: 'you' } });
    Object.assign(post, { goesOutAt: at, goesOutBy: at });
  });
}

export const postRoutes: Routes = {
  'GET /posts': (context) => {
    const { data, query } = context;
    const ids = query.get('ids')?.split(',').slice(0, MAX_IDS_IN_QUERY);
    if (ids) {
      settle(data, context.now);
      const items = ids.flatMap((id) => data.posts.filter((post) => post.id === id)).map(toRow);
      return { items, next: null, total: items.length };
    }
    const all = matching(context);
    const newerThan = query.get('newerThan');
    const end = newerThan ? all.findIndex(({ id }) => id === newerThan) : all.length;
    const cursor = query.get('cursor');
    const start = cursor ? all.findIndex(({ id }) => id === cursor) + 1 : 0;
    const limit = Number(query.get('limit') ?? PAGE_SIZE);
    const stop = Math.min(start + limit, Math.max(0, end));
    const items = all.slice(start, stop).map(toRow);
    return {
      items,
      next: stop < all.length ? (items.at(-1)?.id ?? null) : null,
      total: all.length,
    };
  },
  'GET /posts/ids': (context) => {
    const ids = matching(context).map(({ id }) => id);
    return { ids: ids.slice(0, MAX_POST_IDS), cut: ids.length > MAX_POST_IDS };
  },
  'GET /posts/counts': (context) => {
    const { data, now } = context;
    const counts = Object.fromEntries(
      TABS.map((tab) => {
        const posts = matching({ ...context, query: new URLSearchParams({ tab, sort: 'newest' }) });
        return [tab, { total: posts.length, newest: posts[0]?.id ?? null }];
      })
    ) as Record<Tab, PostCounts[Tab]>;
    return {
      ...counts,
      unchecked: data.posts.filter(({ state, lookedAt }) => state === 'ready' && !lookedAt).length,
      paused: pauseOf(data, now),
      blockedAutomations: data.automations.filter(({ on, block }) => on && block).length,
    } satisfies PostCounts;
  },
  'GET /posts/times': ({ data, query }) => {
    const [from, to] = [query.get('from') ?? '', query.get('to') ?? '9'];
    const times = data.posts
      .filter(({ state, goesOutAt }) => state === 'scheduled' && goesOutAt)
      .map(({ goesOutAt }) => goesOutAt!);
    return { times: times.filter((time) => time >= from && time <= to).sort() };
  },
  'GET /posts/:id': (context) => one(context),
  'PATCH /posts/:id': (context) => {
    const post = one(context);
    const { version, ...changes } = context.body;
    if (version !== post.version) {
      throw new FakeError(409, 'It was changed elsewhere.', { code: 'changed', post });
    }
    if (!post.canEdit) throw new FakeError(409, post.cannotEditReason ?? 'It cannot be changed');
    if (changes.title !== undefined && !changes.title.trim()) {
      throw new FakeError(400, 'Enter a title', { fields: { title: 'Enter a title' } });
    }
    return Object.assign(post, changes, { version: String(Number(version) + 1) });
  },
  'POST /posts': ({ data, body, world, now }) => {
    const { destination, uploadId, ...text } = body;
    const post = aPostDetail({
      ...text,
      id: `new-${++world.counter}`,
      state: destination,
      addedAt: now.toISOString(),
      keptAt: destination === 'ready' ? now.toISOString() : null,
      lookedAt: destination === 'ready',
    });
    data.posts.push(post);
    data.uploads.set(post.id, uploadId);
    return post;
  },
  'POST /posts/keep': (context) => {
    const before: unknown[] = [];
    const result = batch(context, (post) => {
      if (post.state !== 'review' && post.state !== 'ready') return 'It is no longer in Review';
      const { id, state, lookedAt, tags } = post;
      before.push({ id, state, lookedAt, tags });
      Object.assign(post, {
        state: 'ready',
        lookedAt: true,
        keptAt: post.keptAt ?? context.now.toISOString(),
        tags: [...new Set([...tags, ...(context.body.addTags ?? [])])],
      });
    });
    return { ...result, before };
  },
  'POST /posts/undo-keep': (context) => {
    const items = new Map<string, any>(context.body.items.map((item: any) => [item.id, item]));
    return batch(
      context,
      (post) => {
        if (post.state !== 'ready') return 'It is no longer in Ready';
        Object.assign(post, items.get(post.id));
        if (post.state !== 'ready') post.keptAt = null;
      },
      [...items.keys()]
    );
  },
  'POST /posts/reject': (context) =>
    batch(context, (post) => {
      if (post.state !== 'review' && post.state !== 'ready') return 'Only from Review or Ready';
      context.data.trashedFrom.set(post.id, post.state);
      Object.assign(post, { state: 'trash', trashUntil: inDays(7, context.now) });
    }),
  'POST /posts/restore': (context) =>
    batch(context, (post) => {
      if (post.state !== 'trash') return 'It is not in Trash';
      const state = context.data.trashedFrom.get(post.id) ?? 'review';
      Object.assign(post, { state, trashUntil: null });
    }),
  'POST /posts/edit': (context) => {
    const { addTags = [], removeTags = [], folderIds, description } = context.body;
    const before: unknown[] = [];
    const result = batch(context, (post) => {
      if (!post.canEdit) return post.cannotEditReason ?? 'It cannot be changed';
      const { id, tags } = post;
      before.push({ id, tags, folderIds: post.folderIds, description: post.description });
      post.tags = [...new Set([...tags, ...addTags])].filter((tag) => !removeTags.includes(tag));
      if (folderIds) post.folderIds = folderIds;
      if (description !== undefined) post.description = description;
    });
    return { ...result, before };
  },
  'POST /posts/undo-edit': (context) => {
    const items = new Map<string, any>(context.body.items.map((item: any) => [item.id, item]));
    return batch(context, (post) => void Object.assign(post, items.get(post.id)), [
      ...items.keys(),
    ]);
  },
  'POST /posts/schedule': (context) => {
    const { now, body } = context;
    const times = new Map<string, string>(body.items.map(({ id, at }: any) => [id, at]));
    const before: unknown[] = [];
    const result = batch(
      context,
      (post) => {
        const at = times.get(post.id)!;
        if (Date.parse(at) <= now.getTime()) return 'This time has passed';
        if (at > inDays(MAX_DAYS_AHEAD, now)) return 'This is more than a year ahead';
        if (isUncertain(post)) return 'It may already be live. Answer that first.';
        if (!SCHEDULABLE.includes(post.state)) return 'It cannot be scheduled now';
        before.push({ id: post.id, at: post.state === 'scheduled' ? post.goesOutAt : null });
        Object.assign(post, { ...noTime, state: 'scheduled', by: { type: 'you' } });
        Object.assign(post, { goesOutAt: at, goesOutBy: at });
      },
      [...times.keys()]
    );
    return { ...result, before };
  },
  'POST /posts/unschedule': (context) => {
    const before: unknown[] = [];
    const result = batch(context, (post) => {
      if (post.state !== 'scheduled') return 'It is not scheduled';
      before.push({ id: post.id, at: post.goesOutAt });
      Object.assign(post, { ...noTime, state: 'ready' });
    });
    return { ...result, before };
  },
  'POST /posts/publish': publish,
  'POST /posts/to-ready': (context) =>
    batch(context, (post) => {
      if (post.state !== 'failed') return 'It has not failed';
      if (isUncertain(post)) return 'It may already be live. Answer that first.';
      Object.assign(post, { ...noTime, state: 'ready' });
    }),
  'POST /posts/remove': (context) => {
    const { data, body } = context;
    const result = batch(context, (post) => {
      if (isUncertain(post) && !body.mayBeLive) return 'It may already be live. Answer that first.';
      if (post.state === 'sending') return 'It cannot be changed while it is being sent.';
    });
    const gone = new Set(result.posts.map(({ id }) => id));
    data.posts = data.posts.filter(({ id }) => !gone.has(id));
    return result;
  },
  'POST /posts/:id/retry-subscriber': (context) => {
    const post = one(context);
    Object.assign(post, { state: 'waiting_helper', problem: null });
    return toRow(post);
  },

  'POST /deviations/:id/confirm-live': (context) => {
    const post = one(context);
    const { url, fileId } = context.body;
    if (!/^https:\/\/www\.deviantart\.com\/.+\/art\//.test(url)) {
      throw new FakeError(400, 'Enter the link of a post on DeviantArt');
    }
    Object.assign(post.fileList.find(({ id }) => id === fileId)!, { state: 'published', url });
    if (post.fileList.some(({ state }) => state === 'unknown')) return {};
    Object.assign(post, { ...noTime, state: 'published', url, canEdit: false });
    post.publishedAt = context.now.toISOString();
    return {};
  },
  'POST /deviations/:id/publish-again': (context) => {
    const post = one(context);
    post.fileList.find(({ id }) => id === context.body.fileId)!.state = 'waiting';
    if (post.fileList.some(({ state }) => state === 'unknown')) return {};
    post.problem = null;
    publish({ ...context, body: { ids: [post.id] } });
    return {};
  },
  'PATCH /deviations/:id/files/reorder': (context) => {
    const post = one(context);
    const { fileIds } = context.body;
    post.fileList.sort((a, b) => fileIds.indexOf(a.id) - fileIds.indexOf(b.id));
    return {};
  },
};
