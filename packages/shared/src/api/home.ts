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

import type { AgentRequestRow } from './agent-requests.js';
import type { AutomationBlock } from './automations.js';
import type { ComingItem, Lasts } from './coming-up.js';
import type { PostProblem, PostRow } from './posts.js';

export type NeedsYou =
  | { type: 'reconnect' }
  | { type: 'may_be_live'; post: PostRow }
  | { type: 'request'; request: AgentRequestRow }
  | {
      type: 'failed';
      group: string;
      text: string;
      fix: PostProblem['fix'];
      field?: PostProblem['field'];
      ids: string[];
      sample: PostRow[];
    }
  | { type: 'automation'; id: string; name: string; block: AutomationBlock }
  | { type: 'sales_failed'; count: number }
  | { type: 'generator_paused'; id: string; name: string; reason: string }
  | { type: 'comfy_silent'; id: string; name: string; since: string }
  | { type: 'review'; count: number };

/** The parts of Home that are loaded by themselves. */
export type HomePart = 'needsYou' | 'comingUp' | 'lasts' | 'wentOut' | 'week';

/** GET /home. A part that failed is null (`needsYou`: what did load) and named in `missing`. */
export interface Home {
  /** In the order to show, all of them */
  needsYou: NeedsYou[];
  /** The next 5 */
  comingUp: ComingItem[] | null;
  /** Also null if no automation is on */
  lasts: Lasts | null;
  /** In the last 24 hours, with at most 12 posts */
  wentOut: { total: number; posts: PostRow[] } | null;
  /** What went out on each of the last 7 days of the server, today last */
  week: { day: string; count: number }[] | null;
  /** No post was ever added */
  isNew: boolean;
  missing: HomePart[];
}
