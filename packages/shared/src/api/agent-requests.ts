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

export type AgentRequestStatus =
  | 'waiting'
  | 'done'
  | 'refused'
  | 'expired'
  | 'failed'
  | 'cancelled';

/** Something an agent asked for that a person decides. */
export interface AgentRequestRow {
  id: string;
  agentName: string;
  posts: PostRow[];
  state: AgentRequestStatus;
  createdAt: string;
  expiresAt: string;
  /** The name of the account that decided */
  decidedBy: string | null;
  /** What came of it */
  text: string | null;
}

/**
 * GET /agent-requests, waiting ones first. POST /agent-requests/:id/approve and /refuse answer
 * with the row, or 409 if it was decided before, has expired, or posting is paused.
 */
export interface AgentRequestQuery {
  state?: AgentRequestStatus;
  cursor?: string;
  limit?: number;
}
export type AgentRequestList = Page<AgentRequestRow>;
