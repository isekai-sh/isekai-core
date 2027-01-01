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

/**
 * Every page lives under its account: /@mira/posts/ready. The router gets "/@mira" as its
 * basename, so links in the code stay "/posts/ready".
 */

const LAST_ACCOUNT = 'isekai:last-account';

/** "mira" in "/@mira/posts". Null for the login, the callback and old addresses. */
export function accountInAddress(pathname = window.location.pathname): string | null {
  const name = /^\/@([^/]+)/.exec(pathname)?.[1];
  try {
    return name ? decodeURIComponent(name) : null;
  } catch {
    // Such as /@%, which no account is called
    return null;
  }
}

export function basenameOf(username: string | null): string {
  return username ? `/@${encodeURIComponent(username)}` : '/';
}

/** `path` can have a query. */
export function addressOf(username: string, path = '/'): string {
  return basenameOf(username) + (path === '/' ? '/' : path);
}

/** The page that is open, with its account if it has one. */
export function openAddress(): string {
  const { pathname, search, hash } = window.location;
  return pathname + search + hash;
}

/** Pages that every account has. The others show one thing of one account. */
const FOR_EVERYONE =
  /^\/(review|posts\/\w+|automations(\/history)?|sales|folders|generate|requests|settings\/\w+)$/;
const FOR_ADMINS = /^\/settings\/(people|server)$/;

/** Where another account opens: on the same page if it has that one too, or else on its Home. */
export function addressInAccount(
  { username, isAdmin }: { username: string; isAdmin: boolean },
  /** Of the router, so without the account */
  pathname: string
): string {
  const isThere = FOR_EVERYONE.test(pathname) && (isAdmin || !FOR_ADMINS.test(pathname));
  return addressOf(username, isThere ? pathname : '/');
}

/** Loads another page as a whole, so that nothing of this account stays in memory. */
export function leaveTo(address: string): void {
  window.location.replace(address);
}

/** The account used last in this browser. The only thing saved for all accounts together. */
export function lastAccountId(): string | null {
  return localStorage.getItem(LAST_ACCOUNT);
}

export function rememberAccount(id: string): void {
  localStorage.setItem(LAST_ACCOUNT, id);
}

/** The name of anything else that is saved in the browser. */
export const storageKey = (accountId: string, name: string) => `isekai:${accountId}:${name}`;
