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

import type { AgentRequestList, AgentRequestQuery, AgentRequestRow } from '@isekai/shared/api';
import { request } from '@/lib/request';
import { json, toQuery } from './query';

export type AgentPermission = 'edit' | 'schedule' | 'publish' | 'automations';

export interface AgentPerson {
  id: string;
  username: string;
  avatarUrl: string | null;
}

/** What everybody whose account a key covers may see of it. */
export interface CoveringAgentKey {
  id: string;
  name: string;
  creator: AgentPerson;
  permissions: AgentPermission[];
  callsPerMinute: number;
  postsPerDay: number;
  publishNeedsApproval: boolean;
  state: 'active' | 'expired' | 'revoked';
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface AgentKey extends CoveringAgentKey {
  keyPrefix: string;
  postsUsedToday: number;
  accounts: (AgentPerson & { optedOutAt: string | null })[];
}

export interface AgentKeySettings {
  name: string;
  accountIds: string[];
  permissions?: AgentPermission[];
  callsPerMinute?: number;
  postsPerDay?: number;
  publishNeedsApproval?: boolean;
  expiresAt?: string;
}

/** One call of a tool. Null where it was also about accounts that one may not see. */
export interface AgentActivity {
  id: string;
  tool: string;
  result: 'running' | 'done' | 'partial' | 'refused' | 'failed' | null;
  message: string | null;
  createdAt: string;
  finishedAt: string | null;
  accounts: (AgentPerson & { postIds: string[]; refusedPostIds: string[] })[];
}

export const agentKeys = {
  list: () => request<{ keys: AgentKey[] }>('/agent-keys'),
  /** Accounts a new key can cover */
  accounts: () => request<{ accounts: AgentPerson[] }>('/agent-keys/accounts'),
  /** Keys of other people that cover this account */
  covering: () => request<{ keys: CoveringAgentKey[] }>('/agent-keys/covering'),
  /** `key` is never shown again */
  create: (settings: AgentKeySettings) =>
    request<AgentKey & { key: string }>('/agent-keys', json('POST', settings)),
  update: (id: string, changes: Partial<AgentKeySettings>) =>
    request<AgentKey>(`/agent-keys/${id}`, json('PATCH', changes)),
  revoke: (id: string) => request<void>(`/agent-keys/${id}`, json('DELETE')),
  activity: (id: string, cursor?: string) =>
    request<{ activity: AgentActivity[]; nextCursor: string | null }>(
      `/agent-keys/${id}/activity${toQuery({ cursor })}`
    ),
  /** Take this account out of the key of somebody else */
  leave: (id: string) => request<void>(`/agent-keys/${id}/accounts/me`, json('DELETE')),
};

export const agentRequests = {
  list: (query: AgentRequestQuery = {}) =>
    request<AgentRequestList>(`/agent-requests${toQuery({ ...query })}`),
  approve: (id: string) => request<AgentRequestRow>(`/agent-requests/${id}/approve`, json('POST')),
  refuse: (id: string) => request<AgentRequestRow>(`/agent-requests/${id}/refuse`, json('POST')),
};
