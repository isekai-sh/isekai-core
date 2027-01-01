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

import { openAddress } from './account-address';

/** A page of an account. The server checks it again before it sends the browser there. */
const isPage = (address: string | null): address is string => /^\/@[^/]/.test(address ?? '');

/** The login, which goes on to the open page afterwards. */
export function loginAddress(error?: string, returnTo = openAddress()): string {
  const params = new URLSearchParams();
  if (error) params.set('error', error);
  if (isPage(returnTo)) params.set('returnTo', returnTo);
  return params.size > 0 ? `/login?${params}` : '/login';
}

/** The page to open after a login, from the address of the login. */
export function pageAfterLogin(params: URLSearchParams): string {
  const returnTo = params.get('returnTo');
  return isPage(returnTo) ? returnTo : '/';
}
