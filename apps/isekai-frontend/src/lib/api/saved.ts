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
  CreateTemplateRequest,
  Template,
  TemplateType,
  UpdateTemplateRequest,
} from '@isekai/shared';
import { request } from '@/lib/request';

/** Saved tags and saved descriptions */
export const templates = {
  list: (type?: TemplateType) => {
    const query = type ? `?type=${type}` : '';
    return request<{ templates: Template[] }>(`/templates${query}`);
  },
  get: (id: string) => request<Template>(`/templates/${id}`),
  create: (data: CreateTemplateRequest) =>
    request<Template>('/templates', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  update: (id: string, data: UpdateTemplateRequest) =>
    request<Template>(`/templates/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  delete: (id: string) => request<void>(`/templates/${id}`, { method: 'DELETE' }),
};
