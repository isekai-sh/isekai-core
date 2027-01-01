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

import { useEffect } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { create } from 'zustand';
import { TAB_OF_STATE, type PostRow } from '@isekai/shared/api';

interface Listed {
  ids: string[];
  /** Where the open post is, or was before it left the list */
  place: { id: string; index: number } | null;
}
/** The rows of the open page, for the arrows of the panel. */
const useListed = create<Listed>(() => ({ ids: [], place: null }));

/** The page that shows a post, with its panel open. */
export function postAddress({ id, state }: Pick<PostRow, 'id' | 'state'>): string {
  const tab = TAB_OF_STATE[state];
  return `${tab === 'review' ? '/review' : `/posts/${tab}`}?post=${id}`;
}

/**
 * The open post is part of the address, so Back closes it and a reload keeps it.
 *
 * @param listed a page passes the ids of its rows
 */
export function usePostFromUrl(listed?: string[]) {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { ids, place } = useListed();
  const postId = params.get('post');
  const index = postId ? ids.indexOf(postId) : -1;

  const listedKey = listed?.join();
  useEffect(() => {
    if (listedKey === undefined) return;
    useListed.setState({ ids: listedKey ? listedKey.split(',') : [] });
    return () => useListed.setState({ ids: [] });
  }, [listedKey]);
  useEffect(() => {
    if (postId && index >= 0) useListed.setState({ place: { id: postId, index } });
  }, [postId, index]);

  // After a retry or a reject the post is no longer in the list. The one that took its place is next.
  const left = index < 0 && place?.id === postId ? place.index : null;
  const at = (position: number): string | null => ids[position] ?? null;

  const withPost = (id: string | null) => (before: URLSearchParams) => {
    const next = new URLSearchParams(before);
    if (id) next.set('post', id);
    else next.delete('post');
    return next;
  };
  /** The entry of this tab's history was added by opening the panel */
  const isOwnEntry = (location.state as { openedPost?: boolean } | null)?.openedPost === true;

  return {
    postId,
    previousId: left === null ? at(index - 1) : at(left - 1),
    nextId: left === null ? (index >= 0 ? at(index + 1) : null) : at(left),
    /** Going from one post to the next is one step back */
    openPost: (id: string) =>
      setParams(
        withPost(id),
        postId === null
          ? { state: { openedPost: true } }
          : { replace: true, state: location.state as unknown }
      ),
    closePost: () => {
      if (isOwnEntry) navigate(-1);
      else setParams(withPost(null), { replace: true });
    },
  };
}
