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

/** What every route of the API has in common. */

/** Names the account a request is for. Without it a session request is refused. */
export const ACCOUNT_HEADER = 'X-Isekai-Account';

export type ApiErrorCode =
  | 'account_required' // 400
  | 'account_not_signed_in' // 403
  | 'other_account' // 409, with accountId
  | 'changed' // 409, with the current version
  | 'being_published' // 409
  | 'may_be_live' // 409
  | 'posting_paused' // 409
  | 'reconnect_needed' // 409, DeviantArt does not accept the account any more
  | 'automation_busy' // 409
  | 'limit' // 429, with Retry-After
  | 'unavailable'; // 503, with Retry-After

/** The body of every answer that is not 2xx. `message` can be shown as it is. */
export interface ApiErrorBody {
  error: string;
  message: string;
  code?: ApiErrorCode;
  /** With a 400: what is wrong, by the path of the field, such as "schedule.0.times.1" */
  fields?: Record<string, string>;
  /** With `other_account`: the account that owns it */
  accountId?: string;
}

/** One page of a list. `next` is the cursor of the next page, and its content means nothing. */
export interface Page<T> {
  items: T[];
  next: string | null;
}
export const PAGE_SIZE = 48;
export const MAX_PAGE_SIZE = 100;

/** The most ids one batch request takes. */
export const MAX_BATCH = 100;

export type Weekday =
  | 'monday'
  | 'tuesday'
  | 'wednesday'
  | 'thursday'
  | 'friday'
  | 'saturday'
  | 'sunday';
