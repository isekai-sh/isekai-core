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

import type { QueryClient } from '@tanstack/react-query';
import type { HistoryQuery, PostFilter, PostQuery, SaleState } from '@isekai/shared/api';

/**
 * Keys of everything the app loads. The same key must always hold data of the same shape, so a
 * plain query and an infinite query never share one. Invalidate `all` to refresh every shape.
 */
export const postKeys = {
  all: ['posts'],
  lists: ['posts', 'list'],
  /** Infinite query of PostList */
  list: (query: PostQuery) => ['posts', 'list', query],
  /** PostDetail */
  detail: (id: string) => ['posts', 'detail', id],
  /** PostCounts */
  counts: ['posts', 'counts'],
  times: (from: string, to: string) => ['posts', 'times', from, to],
  ids: (filter: PostFilter) => ['posts', 'ids', filter],
} as const;

export const homeKeys = { all: ['home'] } as const;
export const comingUpKeys = {
  all: ['coming-up'],
  range: (from: string | undefined, days: number) => ['coming-up', from, days],
} as const;
export const pauseKeys = {
  preview: (until: string | null) => ['pause', 'preview', until],
} as const;

export const automationKeys = {
  all: ['automations'],
  list: ['automations', 'list'],
  detail: (id: string) => ['automations', 'detail', id],
  tiers: ['automations', 'tiers'],
} as const;
export const historyKeys = {
  all: ['history'],
  /** Infinite query of HistoryList */
  list: (query: HistoryQuery) => ['history', 'list', query],
  detail: (id: string) => ['history', 'detail', id],
} as const;

export const salesKeys = {
  all: ['sales'],
  /** Infinite query of SalesList */
  list: (state: SaleState | undefined) => ['sales', 'list', state],
} as const;
export const savedPriceKeys = { all: ['price-presets'] } as const;
export const savedTextKeys = {
  all: ['templates'],
  tags: ['templates', 'tag'],
  descriptions: ['templates', 'description'],
} as const;
export const requestKeys = {
  all: ['agent-requests'],
  /** Infinite query of AgentRequestList */
  list: ['agent-requests', 'list'],
} as const;
export const connectionKeys = { all: ['connections'] } as const;

export const galleryFolderKeys = {
  all: ['gallery-folders'],
  /** Gallery page: infinite query of all folders. */
  pages: ['gallery-folders', 'pages'],
  /** Folder picker. */
  picker: ['gallery-folders', 'picker'],
  /** One gallery: to find its name. */
  detail: ['gallery-folders', 'detail'],
} as const;

/** After posts, their times or the pause changed: everything that shows them. */
export function refreshPosts(client: QueryClient): Promise<unknown> {
  return Promise.all(
    [postKeys, homeKeys, comingUpKeys, automationKeys, historyKeys, salesKeys, requestKeys].map(
      ({ all }) => client.invalidateQueries({ queryKey: all })
    )
  );
}
