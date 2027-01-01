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

/** What waits for a person, for Home and for agents. */
import type { NeedsYou } from '@isekai/shared/api';
import { notBuilt } from './not-built.js';

/**
 * All of it, in the order of Home.
 *
 * @returns `isComplete` false if a part could not be loaded; the rest is still there
 */
export async function needsYou(
  _userId: string
): Promise<{ items: NeedsYou[]; isComplete: boolean }> {
  return notBuilt('What needs you');
}
