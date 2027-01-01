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

import type { ApiKey, CreateApiKeyRequest, CreateApiKeyResponse } from '@isekai/shared';
import type { Connections } from '@isekai/shared/api';
import { request } from '@/lib/request';

/** Upload keys */
export const apiKeys = {
  list: () => request<{ apiKeys: ApiKey[] }>('/api-keys'),
  create: (data: CreateApiKeyRequest) =>
    request<CreateApiKeyResponse>('/api-keys', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  revoke: (id: string) => request<void>(`/api-keys/${id}`, { method: 'DELETE' }),
  delete: (id: string) => request<void>(`/api-keys/${id}/permanent`, { method: 'DELETE' }),
};

export const connections = {
  get: () => request<Connections>('/connections'),
};
