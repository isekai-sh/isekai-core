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

import { Outlet, useSearchParams } from 'react-router-dom';
import { PageHeader } from '@/components/shared/PageHeader';
import { useCounts } from '@/hooks/useCounts';
import { SearchResults } from './SearchResults';

/** The title, the tabs and the search of all Posts pages. A search takes the place of the tab. */
export default function PostsLayout() {
  const [params, setParams] = useSearchParams();
  const { data: counts } = useCounts();
  const search = params.get('q') ?? '';

  const setSearch = (value: string) =>
    setParams(
      (before) => {
        const next = new URLSearchParams(before);
        if (value) next.set('q', value);
        else next.delete('q');
        return next;
      },
      { replace: true }
    );

  return (
    <>
      <PageHeader
        title="Posts"
        tabs={[
          { to: '/posts/ready', label: 'Ready', count: counts?.ready.total },
          { to: '/posts/coming', label: 'Coming up', count: counts?.coming.total },
          { to: '/posts/published', label: 'Published' },
          {
            to: '/posts/failed',
            label: 'Failed',
            count: counts?.failed.total || undefined,
            tone: 'danger',
          },
        ]}
        search={{ value: search, onChange: setSearch, placeholder: 'Search posts' }}
        more={[{ label: 'Trash', to: '/posts/trash' }]}
      />
      {search.trim() ? <SearchResults search={search.trim()} /> : <Outlet />}
    </>
  );
}
