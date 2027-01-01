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

import type { Tab } from '@isekai/shared/api';
import { EmptyState } from '@/components/shared/EmptyState';
import { PostRowView } from '@/components/shared/PostRowView';
import { PostPageList } from './PostPageList';
import { usePostPage } from './usePostPage';

/** Posts in all states, or in one tab, each with what happens with it. */
export function SearchResults({
  search,
  tab,
  where,
}: {
  search: string;
  tab?: Tab;
  where: string;
}) {
  const page = usePostPage({ q: search, ...(tab ? { tab } : {}) });
  return (
    <PostPageList
      page={page}
      kind="rows"
      empty={
        <EmptyState
          title={`No post matches "${search}".`}
          text={
            tab
              ? `Searched title and tags only in ${where}.`
              : 'Searched title and tags in all states, also Trash.'
          }
        />
      }
    >
      {page.list.posts.map((post) => (
        <div key={post.id} data-post={post.id}>
          <PostRowView post={post} onOpen={() => page.openPost(post.id)} />
        </div>
      ))}
    </PostPageList>
  );
}
