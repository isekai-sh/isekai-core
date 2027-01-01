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

import type { ComingUp, Home, PauseInput, PauseState, ResumeResult } from '@isekai/shared/api';
import { request } from '@/lib/request';
import { json, toQuery } from './query';

export const home = {
  get: () => request<Home>('/home'),
};

export const comingUp = {
  /** `from`: a day on the server, "2027-01-01". Today if left out. */
  get: (range: { from?: string; days?: number } = {}) =>
    request<ComingUp>(`/coming-up${toQuery(range)}`),
};

export const pause = {
  /** What a pause until then, or until somebody resumes, would do. */
  preview: (until: string | null) => request<PauseState>(`/pause${toQuery({ until })}`),
  set: (input: PauseInput) => request<PauseState>('/pause', json('PUT', input)),
  resume: () => request<ResumeResult>('/pause', json('DELETE')),
};
