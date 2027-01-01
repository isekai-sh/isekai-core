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

import { logger } from './logger.js';

const TIMEOUT_MS = 10_000;

/**
 * Tidy up after a change that is already saved. A failure is only logged, because reporting
 * it would make the change look undone. Redis can keep a caller waiting, hence the limit.
 *
 * @returns what the work returned, or undefined if it failed
 */
export async function afterCommit<T>(label: string, work: () => Promise<T>) {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Timed out')), TIMEOUT_MS);
      }),
    ]);
  } catch (error) {
    logger.error(`Could not ${label}`, {
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
