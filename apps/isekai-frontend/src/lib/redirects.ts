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

/** Addresses of earlier versions, so that bookmarks and links in old messages keep working. */
const NEW_PATHS: Record<string, string> = {
  '/dashboard': '/',
  '/draft': '/posts/ready',
  '/schedule': '/posts/ready',
  '/scheduled': '/posts/coming',
  '/queue': '/posts/coming',
  '/published': '/posts/published',
  '/history': '/posts/published',
  '/activity': '/posts/published',
  '/failed': '/posts/failed',
  '/deviations/:id': '/post/:id',
  '/automation': '/automations',
  '/automation/:id': '/automations/:id',
  '/subscription-queue': '/automations/history',
  '/exclusives-queue': '/sales',
  '/sale-queue': '/sales',
  '/galleries': '/folders',
  '/galleries/:id': '/folders/:id',
  '/generation': '/generate',
  '/api-keys': '/settings/connections',
  '/templates': '/settings/saved',
  '/templates/tags': '/settings/saved',
  '/templates/descriptions': '/settings/saved',
  '/templates/prices': '/sales?prices=1',
  '/price-presets': '/sales?prices=1',
  '/settings': '/settings/accounts',
};

/** Tabs that became pages of their own. */
const NEW_TABS: Record<string, string> = {
  '/templates?prices': '/sales?prices=1',
  '/settings?team': '/settings/people',
  '/settings?instance': '/settings/server',
};

/** Where the page of an old address is now, or null if there never was one. */
export function newAddress(pathname: string, search = ''): string | null {
  const path = pathname.replace(/\/+$/, '').toLowerCase() || '/';
  const query = new URLSearchParams(search);
  const byTab = NEW_TABS[`${path}?${query.get('tab')}`];
  if (byTab) return byTab;

  const exact = NEW_PATHS[path];
  // The tabs of Generate are still the same
  if (exact) return exact === '/generate' ? exact + search : exact;

  const [, section, id, ...rest] = pathname.replace(/\/+$/, '').split('/');
  const withId = id && rest.length === 0 && NEW_PATHS[`/${section.toLowerCase()}/:id`];
  return withId ? withId.replace(':id', id) : null;
}
