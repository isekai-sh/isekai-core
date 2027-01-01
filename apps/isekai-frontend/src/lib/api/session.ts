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

import type { AuthStartInput, AuthStartResult, Session, SignOutInput } from '@isekai/shared/api';
import { request } from '@/lib/request';
import { json } from './query';

/** These name no account: they are about all accounts of this browser. */
export const session = {
  get: () => request<Session>('/auth/session'),
  start: (input: AuthStartInput) => request<AuthStartResult>('/auth/start', json('POST', input)),
  signOut: (input: SignOutInput) => request<Session>('/auth/sign-out', json('POST', input)),
};
