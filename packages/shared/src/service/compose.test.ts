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

import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = (path: string) =>
  readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8');

/** The seconds a service gives its running work, from the call in its source. */
function limitOf(source: string): number {
  return Number(/shutdownLimitMs\((\d+)\)/.exec(read(source))![1]);
}

const limits = {
  backend: limitOf('apps/isekai-backend/src/index.ts'),
  publisher: limitOf('apps/isekai-publisher/src/index.ts'),
  'media-worker': limitOf('apps/isekai-publisher/src/media-worker.ts'),
};

it.each([
  ['docker-compose.yml', ['backend', 'publisher']],
  ['docker-compose.prod.yml', ['backend', 'publisher', 'media-worker']],
] as const)(
  'gives the services in %s time to stop and one timezone, and asks if they are ready',
  (path, names) => {
    for (const name of names) {
      const service = read(path)
        .split(/^ {2}(?=[a-z-]+:$)/m)
        .find((section) => section.startsWith(`${name}:`))!;
      const grace = Number(/stop_grace_period: (\d+)s/.exec(service)?.[1]);
      // 5 more seconds for a forced stop, and some for the exit
      expect(grace, name).toBeGreaterThanOrEqual(limits[name] + 10);
      expect(service, name).toMatch(/localhost:\d+(\/api)?\/ready/);
      // With different timezones, the services would not agree on when automations run
      expect(service, name).toContain('      TZ: ${TZ:-UTC}\n');
    }
  }
);
