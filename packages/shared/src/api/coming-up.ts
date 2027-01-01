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

import type { AutomationBlock } from './automations.js';
import type { PostRow } from './posts.js';

export type ComingItem =
  | { type: 'post'; at: string; post: PostRow }
  | {
      type: 'run';
      at: string;
      /** Minutes */
      lateByUpTo: number;
      automation: { id: string; name: string };
      audience: { tiers: string[] } | null;
      wanted: number;
      available: number;
      takes: 'oldest' | 'newest' | 'random';
      /** At most 6. Empty for random. */
      likely: { id: string; title: string; picture: string | null }[];
      blocked: AutomationBlock | null;
    };
export type ComingPost = Extract<ComingItem, { type: 'post' }>;
export type ComingRun = Extract<ComingItem, { type: 'run' }>;

/** How long the Ready images last. `until` is null if that is longer than 60 days. */
export interface Lasts {
  left: number;
  perDay: number;
  until: string | null;
}

/** The times are those after resuming at `until`, or now. */
export interface PauseState {
  since: string;
  until: string | null;
  waiting: number;
  firstAt: string | null;
  lastAt: string | null;
}

/**
 * GET /coming-up?from=2027-01-01&days=14, in days of the server, 1 to 31. At most
 * MAX_COMING_ITEMS, and then `to` is earlier than asked for.
 */
export interface ComingUp {
  from: string;
  to: string;
  items: ComingItem[];
  waitingForHelper: PostRow[];
  /** Null: no automation is on */
  lasts: Lasts | null;
  pause: PauseState | null;
}
export const MAX_COMING_ITEMS = 1000;

/** GET /pause?until= -> PauseState, what would happen. PUT /pause -> PauseState */
export interface PauseInput {
  until: string | null;
}
/** DELETE /pause */
export interface ResumeResult {
  moved: { id: string; at: string }[];
}
