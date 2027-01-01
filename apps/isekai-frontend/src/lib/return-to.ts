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

// Not under an account: the page after the login can be of another one
const KEY = 'isekai:return-to';
const isAuthPage = (path: string) => /^\/(login|callback)\b/.test(path);

/** Keeps the open page over a login, which leaves the app for DeviantArt. */
export function rememberPage(): void {
  const { pathname, search, hash } = window.location;
  if (!isAuthPage(pathname)) sessionStorage.setItem(KEY, pathname + search + hash);
}

/** The address to open after a login, with the account in it. Works once. */
export function takeRememberedPage(): string {
  const path = sessionStorage.getItem(KEY);
  sessionStorage.removeItem(KEY);
  return path && /^\/(?![/\\])/.test(path) ? path : '/';
}
