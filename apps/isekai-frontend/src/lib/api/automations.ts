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

import type {
  AutomationInput,
  AutomationList,
  AutomationPreview,
  AutomationRow,
  AutomationUpdate,
  HistoryList,
  HistoryQuery,
  PreviewInput,
  RunDetail,
  RunNowResult,
  TierList,
} from '@isekai/shared/api';
import { request } from '@/lib/request';
import { json, toQuery } from './query';

export const automations = {
  list: () => request<AutomationList>('/automations'),
  get: (id: string) => request<AutomationRow>(`/automations/${id}`),
  create: (input: AutomationInput) => request<AutomationRow>('/automations', json('POST', input)),
  save: (id: string, input: AutomationUpdate) =>
    request<AutomationRow>(`/automations/${id}`, json('PUT', input)),
  remove: (id: string) => request<void>(`/automations/${id}`, json('DELETE')),
  setOn: (id: string, on: boolean) =>
    request<AutomationRow>(`/automations/${id}/state`, json('POST', { on })),
  duplicate: (id: string) => request<AutomationRow>(`/automations/${id}/duplicate`, json('POST')),
  dismissNotice: (id: string) =>
    request<AutomationRow>(`/automations/${id}/dismiss-notice`, json('POST')),
  run: (id: string, posts: number) =>
    request<RunNowResult>(`/automations/${id}/run`, json('POST', { posts })),
  preview: (input: PreviewInput) =>
    request<AutomationPreview>('/automations/preview', json('POST', input)),
  tiers: () => request<TierList>('/automations/tiers'),
};

export const history = {
  list: (query: HistoryQuery = {}) => request<HistoryList>(`/history${toQuery({ ...query })}`),
  get: (id: string) => request<RunDetail>(`/history/${id}`),
};
