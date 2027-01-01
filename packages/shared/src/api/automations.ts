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

import type { Weekday } from './common.js';
import type { ComingRun, Lasts } from './coming-up.js';
import type { RunRow } from './history.js';

/** Posts at times of the day, or every so many minutes. Exactly one of the two. */
export interface ScheduleLine {
  /** Each time, 1 to 100 */
  posts: number;
  /** "HH:mm" in server time, 1 to 24 of them */
  times?: string[];
  /** 15 to 10080 */
  everyMinutes?: number;
  /** Empty: every day */
  days: Weekday[];
}
export const MAX_SCHEDULE_LINES = 10;

/** A value an automation gives to an image that has none. */
export interface Fill<T> {
  value: T;
  /** Also over what the image has */
  replace: boolean;
}

export type Audience = { type: 'everyone' } | { type: 'subscribers'; tiers: string[] };

export interface AutomationInput {
  name: string;
  on: boolean;
  /** 1 to MAX_SCHEDULE_LINES */
  schedule: ScheduleLine[];
  audience: Audience;
  takes: 'oldest' | 'newest' | 'random';
  /** Minutes */
  lateByUpTo: 0 | 5 | 15 | 30 | 60;
  privateOnly: boolean;
  savedPriceId: string | null;
  fillIn: {
    description?: Fill<string>;
    tags?: Fill<string[]>;
    folderIds?: Fill<string[]>;
    matureLevel?: Fill<'moderate' | 'strict'>;
    displaySize?: Fill<number>;
  };
  /** They have no "missing", so they are set on every image. */
  always: {
    isMature?: boolean;
    allowComments?: boolean;
    allowDownload?: boolean;
    isAiGenerated?: boolean;
    noAi?: boolean;
    watermark?: boolean;
  };
}

/** Why an automation that is on cannot post. */
export interface AutomationBlock {
  reason: 'paused' | 'reconnect' | 'no_images' | 'helper_silent' | 'no_times';
  text: string;
  fix: 'resume' | 'reconnect' | 'add_images' | 'helper' | 'edit';
}

export interface AutomationRow extends AutomationInput {
  id: string;
  /** "3 posts a day, at 10:30, 15:30 and 20:30. Oldest first." */
  sentence: string;
  block: AutomationBlock | null;
  /** It can post, but not all it should */
  warning: string | null;
  nextAt: string | null;
  last: RunRow | null;
  /** What an update changed. Goes away with a save or /dismiss-notice. */
  notice: string | null;
  version: string;
}

/** GET /automations. Those that are on come first, by their next time. */
export interface AutomationList {
  automations: AutomationRow[];
  /** The same as in Coming up. Null if none is on, or nobody knows when posting goes on. */
  lasts: Lasts | null;
}
/** PUT /automations/:id -> AutomationRow, or 409 `changed` with the current one in `automation` */
export type AutomationUpdate = AutomationInput & { version: string };
/** POST /automations/preview. The id is that of the automation being edited. */
export type PreviewInput = AutomationInput & { id?: string };
export interface AutomationPreview {
  sentence: string;
  /** The next 8 */
  runs: ComingRun[];
  lasts: Lasts | null;
  /** Other automations that are on and take the same images */
  sharedWith: number;
}
/** POST /automations/:id/state -> AutomationRow */
export interface AutomationStateInput {
  on: boolean;
}
/** POST /automations/:id/run -> 202. Only while it is on and posting is not paused. */
export interface RunNowInput {
  posts: number;
}
export interface RunNowResult {
  /** Of GET /history/:id */
  runId: string;
}
/** GET /automations/tiers: names used in automations and past jobs */
export interface TierList {
  tiers: string[];
}
