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

import { describe, expect, it } from 'vitest';
import { newAddress } from './redirects';

describe('newAddress', () => {
  it.each([
    ['/dashboard', '/'],
    ['/draft', '/posts/ready'],
    ['/schedule', '/posts/ready'],
    ['/scheduled', '/posts/coming'],
    ['/queue', '/posts/coming'],
    ['/published', '/posts/published'],
    ['/history', '/posts/published'],
    ['/activity', '/posts/published'],
    ['/failed', '/posts/failed'],
    ['/deviations/Ab1', '/post/Ab1'],
    ['/automation', '/automations'],
    ['/automation/Ab1', '/automations/Ab1'],
    ['/subscription-queue', '/automations/history'],
    ['/exclusives-queue', '/sales'],
    ['/sale-queue', '/sales'],
    ['/galleries', '/folders'],
    ['/galleries/Ab1', '/folders/Ab1'],
    ['/generation', '/generate'],
    ['/generation?tab=history', '/generate?tab=history'],
    ['/api-keys', '/settings/connections'],
    ['/templates', '/settings/saved'],
    ['/templates?tab=tags', '/settings/saved'],
    ['/templates?tab=descriptions', '/settings/saved'],
    ['/templates?tab=prices', '/sales?prices=1'],
    ['/templates/tags', '/settings/saved'],
    ['/templates/descriptions', '/settings/saved'],
    ['/templates/prices', '/sales?prices=1'],
    ['/price-presets', '/sales?prices=1'],
    ['/settings', '/settings/accounts'],
    ['/settings?tab=account', '/settings/accounts'],
    ['/settings?tab=team', '/settings/people'],
    ['/settings?tab=instance', '/settings/server'],
    ['/draft/', '/posts/ready'],
  ])('%s is now %s', (old, now) => {
    const { pathname, search } = new URL(old, 'http://isekai.test');
    expect(newAddress(pathname, search)).toBe(now);
  });

  it.each(['/', '/unknown', '/deviations/1/edit', '/draft/1', '/constructor'])(
    '%s was never a page',
    (path) => {
      expect(newAddress(path)).toBeNull();
    }
  );
});
