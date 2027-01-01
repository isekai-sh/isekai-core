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

/**
 * The one way a post leaves the schedule without being published.
 *
 * Scheduling, publishing, curation and automations all refuse a draft that still
 * has a date, so every return to draft and every failure must clear the schedule
 * in the same update. Spread the result into the update's `data`.
 */
const UNSCHEDULED = {
  scheduledAt: null,
  actualPublishAt: null,
  jitterSeconds: 0,
} as const;

/** Omit `errorMessage` to keep the saved one; pass null to clear it. */
export function returnToDraft(errorMessage?: string | null) {
  return {
    status: 'draft' as const,
    ...UNSCHEDULED,
    ...(errorMessage === undefined ? {} : { errorMessage }),
  };
}

/** Failed posts are left out of automations and wait for the artist. */
export function markFailed(errorMessage: string) {
  return { status: 'failed' as const, ...UNSCHEDULED, errorMessage };
}
