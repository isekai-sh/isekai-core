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

import { request } from '@/lib/request';

export interface InstanceUser {
  id: string;
  daUserId: string;
  daUsername: string;
  daAvatar: string | null;
  role: 'admin' | 'member';
  createdAt: string;
  lastLoginAt: string | null;
  /** Posts of this member that may already be live. Removing the member deletes their originals. */
  mayBeLiveCount: number;
}

export interface InstanceInfo {
  instanceId: string | null;
  tier: 'pro' | 'agency' | 'self-hosted';
  limits: {
    maxDaAccounts: number;
    currentDaAccounts: number;
    unlimited: boolean;
  };
  stats: {
    teamMembers: number;
    deviations: number;
    storageUsedBytes: number;
  };
  settings: {
    teamInvitesEnabled: boolean;
    whitelabelEnabled: boolean;
  };
}

export interface InstanceSettings {
  teamInvitesEnabled: boolean;
}

export interface AccountHealth {
  id: string;
  username: string;
  avatarUrl: string | null;
  state: 'active' | 'reauth_required';
  needsReauth: boolean;
  accessTokenExpiresAt: string;
  refreshTokenEstimatedExpiresAt: string;
  lastValidatedAt: string | null;
  lastSuccessfulRefreshAt: string | null;
  lastRefreshAttemptAt: string | null;
  failureCode: string | null;
  failureAt: string | null;
  scheduledCount: number;
  enabledAutomationCount: number;
}

export const admin = {
  getTeam: () => request<{ users: InstanceUser[] }>('/admin/team'),
  /** `mayBeLive`: the admin was warned about posts that may already be live. */
  removeTeamMember: (id: string, { mayBeLive = false }: { mayBeLive?: boolean } = {}) =>
    request<{
      success: boolean;
      message: string;
      cleanup: { jobsCancelled: number; filesQueued: number; cacheKeysDeleted: number } | null;
    }>(`/admin/team/${id}${mayBeLive ? '?mayBeLive=true' : ''}`, { method: 'DELETE' }),
  /** There is always an admin: the last one cannot become a member. */
  setRole: (id: string, role: InstanceUser['role']) =>
    request<Pick<InstanceUser, 'id' | 'role'>>(`/admin/team/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    }),
  getInstance: () => request<InstanceInfo>('/admin/instance'),
  getAccountHealth: () =>
    request<{ checkedAt: string; accounts: AccountHealth[] }>('/admin/account-health'),
  getSettings: () => request<InstanceSettings>('/admin/settings'),
  updateSettings: (data: Partial<InstanceSettings>) =>
    request<InstanceSettings>('/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
};

export interface WhitelabelConfig {
  enabled: boolean;
  productName: string;
  logoUrl: string | null;
  faviconUrl: string | null;
  footerText: string | null;
  supportEmail: string | null;
}

export interface LimitsConfig {
  maxAccounts: number;
  currentAccounts: number;
  unlimited: boolean;
  teamInvitesEnabled: boolean;
}

export interface InstanceConfig {
  tier: string;
  productName: string;
  /** All times in the app are in this timezone */
  timezone: string;
}

export const config = {
  getWhitelabel: () => request<WhitelabelConfig>('/config/whitelabel'),
  getLimits: () => request<LimitsConfig>('/config/limits'),
  getInstance: () => request<InstanceConfig>('/config/instance'),
};
