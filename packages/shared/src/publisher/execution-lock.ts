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

/** A worker that has held a post for longer than this is taken for dead. */
const STALE_LOCK_MS = 30 * 60 * 1000;

const staleSince = () => new Date(Date.now() - STALE_LOCK_MS);

/** Filter for posts that no worker holds. A worker that lost its post sends nothing more. */
export function notBeingPublished() {
  return { OR: [{ executionLockId: null }, { executionLockedAt: { lt: staleSince() } }] };
}

/** True if a worker is publishing this post right now. */
export function isBeingPublished(post: {
  executionLockId: string | null;
  executionLockedAt: Date | null;
}): boolean {
  if (!post.executionLockId) return false;
  return !post.executionLockedAt || post.executionLockedAt >= staleSince();
}
