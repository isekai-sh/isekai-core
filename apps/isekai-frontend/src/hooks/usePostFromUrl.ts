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
import { useSearchParams } from 'react-router-dom';
import { create } from 'zustand';
import { TAB_OF_STATE, type PostRow } from '@isekai/shared/api';

/** The rows of the open page, for the arrows of the panel. */
const useListed = create<{ ids: string[] }>(() => ({ ids: [] }));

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
  const ids = useListed((state) => state.ids);
  const postId = params.get('post');
  const index = postId ? ids.indexOf(postId) : -1;

  const listedKey = listed?.join();
  useEffect(() => {
    if (listedKey === undefined) return;
    useListed.setState({ ids: listedKey ? listedKey.split(',') : [] });
    return () => useListed.setState({ ids: [] });
  }, [listedKey]);

  const show = (id: string | null, replace: boolean) =>
    setParams(
      (before) => {
        const next = new URLSearchParams(before);
        if (id) next.set('post', id);
        else next.delete('post');
        return next;
      },
      { replace }
    );

  return {
    postId,
    previousId: index > 0 ? ids[index - 1] : null,
    nextId: index >= 0 ? (ids[index + 1] ?? null) : null,
    /** Going from one post to the next is one step back */
    openPost: (id: string) => show(id, postId !== null),
    closePost: () => show(null, true),
  };
}
