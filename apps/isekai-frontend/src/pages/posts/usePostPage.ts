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

import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useDebounce } from 'use-debounce';
import type { BatchResult, PostFilter, PostRow } from '@isekai/shared/api';
import type { PostWindow } from '@/components/post/PostWindows';
import { notify } from '@/components/shared/notify';
import { usePostActions } from '@/hooks/usePostActions';
import { usePostFromUrl } from '@/hooks/usePostFromUrl';
import { usePostList } from '@/hooks/usePostList';
import { useSelection } from '@/hooks/useSelection';
import { posts as postsApi } from '@/lib/api/posts';
import { loadRows, type ListQuery } from '@/lib/post-lists';
import { errorText } from '@/lib/request';

/** So many rows before the end, the arrows of the panel load the next page */
const AHEAD = 4;

/**
 * What every list of posts does: rows, selection, actions, and the panel over it.
 *
 * @param canChoose false for a post that has nothing to do together with others
 */
export function usePostPage(query: ListQuery, canChoose: (post: PostRow) => boolean = () => true) {
  const list = usePostList(query);
  const ids = list.posts.map(({ id }) => id);
  const fixed = new Set(list.posts.filter((post) => !canChoose(post)).map(({ id }) => id));
  const choosable = ids.filter((id) => !fixed.has(id));
  const selection = useSelection(choosable, query);
  const actions = usePostActions();
  const { postId, openPost } = usePostFromUrl(ids);
  const [open, setOpen] = useState<PostWindow | null>(null);

  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = list;
  const isNearEnd = postId !== null && ids.indexOf(postId) >= ids.length - AHEAD;
  useEffect(() => {
    if (isNearEnd && hasNextPage && !isFetchingNextPage && !isFetchNextPageError) {
      void fetchNextPage();
    }
  }, [isNearEnd, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

  /** The chosen ones in the order of the list */
  const chosenIds = () => {
    const place = new Map(ids.map((id, index) => [id, index]));
    const at = (id: string) => place.get(id) ?? ids.length;
    return [...selection.ids].sort((a, b) => at(a) - at(b));
  };
  const chosen = list.posts.filter(({ id }) => selection.has(id));

  /** Opens a window for the selection, or for these posts. */
  const ask = async (kind: PostWindow['kind'], posts?: PostRow[]) => {
    if (posts) return setOpen({ kind, posts, ids: posts.map(({ id }) => id) });
    const wanted = chosenIds();
    const needsAll = kind === 'schedule' || kind === 'sell';
    if (!needsAll || chosen.length === wanted.length) {
      return setOpen({ kind, posts: chosen, ids: wanted });
    }
    try {
      const rows = await loadRows(wanted);
      setOpen({ kind, posts: rows, ids: rows.map(({ id }) => id) });
    } catch (error) {
      notify(errorText(error), { tone: 'error' });
    }
  };

  /**
   * After an action only what was refused stays chosen. Posts with new tags stay chosen all, as
   * they are often scheduled next.
   */
  const settle = ({ refused }: BatchResult, kind?: PostWindow['kind']) => {
    const isEdit = kind === 'tags' || kind === 'folder' || kind === 'description';
    if (!isEdit || refused.length > 0) selection.keep(refused.map(({ id }) => id));
  };

  const selectAll = async () => {
    const { sort: _sort, limit: _limit, ...filter } = query;
    try {
      const all = await postsApi.ids(filter as PostFilter);
      const free = all.ids.filter((id) => !fixed.has(id));
      selection.selectAll(free);
      if (all.cut) notify(`The first ${free.length.toLocaleString('en-US')} are selected`);
    } catch (error) {
      notify(errorText(error), { tone: 'error' });
    }
  };

  return {
    list,
    selection,
    actions,
    chosen,
    chosenIds,
    /** How many can be chosen, as far as they are loaded */
    total: list.total === undefined ? undefined : list.total - fixed.size,
    openPost,
    ask,
    settle,
    selectAll,
    /** For PostWindows */
    windows: { open, actions, onDone: settle, onClose: () => setOpen(null) },
  };
}
export type PostPage = ReturnType<typeof usePostPage>;

/** The search of the address, when it narrows the open tab instead of taking its place. */
export function useSearchInTab(): string | undefined {
  const [params] = useSearchParams();
  const [search] = useDebounce(params.get('q')?.trim(), 250);
  return (params.get('only') && params.get('q') && search) || undefined;
}
