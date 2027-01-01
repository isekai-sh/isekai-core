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

import { Outlet, useLocation, useSearchParams } from 'react-router-dom';
import { useDebounce } from 'use-debounce';
import type { Tab } from '@isekai/shared/api';
import { PageHeader } from '@/components/shared/PageHeader';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useCounts } from '@/hooks/useCounts';
import { SearchResults } from './SearchResults';

const NAMES: Partial<Record<string, string>> = {
  ready: 'Ready',
  coming: 'Coming up',
  published: 'Published',
  failed: 'Failed',
  trash: 'Trash',
};

/** The title, the tabs and the search of all Posts pages. A search takes the place of the tab. */
export default function PostsLayout() {
  const [params, setParams] = useSearchParams();
  const { data: counts } = useCounts();
  const tab = useLocation().pathname.split('/')[2] ?? 'ready';
  const where = NAMES[tab] ?? 'Ready';
  const search = params.get('q') ?? '';
  const isOnly = params.get('only') !== null;
  const [settled] = useDebounce(search.trim(), 250);
  // Empty at once, so that the tab is back without a wait
  const wanted = search.trim() && settled;

  const set = (name: string, value: string) =>
    setParams(
      (before) => {
        const next = new URLSearchParams(before);
        if (value) next.set(name, value);
        else next.delete(name);
        if (!next.get('q')) next.delete('only');
        return next;
      },
      { replace: true }
    );

  return (
    <>
      <PageHeader
        title="Posts"
        tabs={[
          { to: '/posts/ready', label: 'Ready', count: counts?.ready?.total },
          { to: '/posts/coming', label: 'Coming up', count: counts?.coming?.total },
          { to: '/posts/published', label: 'Published' },
          {
            to: '/posts/failed',
            label: 'Failed',
            count: counts?.failed?.total || undefined,
            tone: 'danger',
          },
        ]}
        search={{
          value: search,
          onChange: (value) => set('q', value),
          placeholder: 'Search posts',
        }}
        more={[{ label: 'Trash', to: '/posts/trash' }]}
      />
      {search.trim() && (
        <div className="mb-4 flex min-h-9 items-center gap-3">
          <Switch
            id="only-in-tab"
            checked={isOnly}
            onCheckedChange={(isOn) => set('only', isOn ? '1' : '')}
          />
          <Label htmlFor="only-in-tab" className="font-normal">
            Only in {where}
          </Label>
        </div>
      )}
      {/* These pages search by themselves, with everything that can be done there */}
      {!search.trim() || (isOnly && tab !== 'coming') ? (
        <Outlet />
      ) : (
        wanted && (
          <SearchResults search={wanted} tab={isOnly ? (tab as Tab) : undefined} where={where} />
        )
      )}
    </>
  );
}
