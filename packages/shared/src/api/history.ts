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

import type { Page } from './common.js';
import type { PostRow } from './posts.js';

export type RunOutcome = 'working' | 'done' | 'partly' | 'nothing' | 'skipped' | 'missed';
export type RunReason =
  | 'no_images'
  | 'waiting_for_check'
  | 'helper_silent'
  | 'upload_failed'
  | 'paused'
  | 'reconnect'
  | 'server_off'
  | 'interrupted'
  | 'other';

/** One planned time of an automation, or a row of missed ones. */
export interface RunRow {
  id: string;
  automation: { id: string; name: string };
  plannedFor: string;
  /** The last time of a row of missed ones */
  plannedUntil: string | null;
  missed: number;
  wanted: number;
  taken: number;
  wentOut: number;
  failed: number;
  /** Taken, and neither out nor failed yet. The rest was deleted or taken back by hand since. */
  onTheWay: number;
  outcome: RunOutcome;
  reason: { code: RunReason; text: string } | null;
  manual: boolean;
  /** False for runs of versions that did not keep what was wanted and taken */
  detailed: boolean;
  /** At most 4 */
  sample: PostRow[];
}

/** GET /history, newest first */
export interface HistoryQuery {
  automation?: string;
  problems?: boolean;
  cursor?: string;
  limit?: number;
}
export type HistoryList = Page<RunRow>;
/** GET /history/:id */
export type RunDetail = RunRow & { posts: PostRow[] };
