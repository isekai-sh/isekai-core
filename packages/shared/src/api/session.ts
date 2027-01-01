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

/** An account that is signed in in this browser. */
export interface SessionAccount {
  id: string;
  username: string;
  picture: string | null;
  isAdmin: boolean;
  needsReconnect: boolean;
  toReview: number;
  failed: number;
}
/** The most accounts one browser can have signed in. */
export const MAX_SESSION_ACCOUNTS = 10;

/** GET /auth/session, or 401 if nobody is signed in. Like the next two, without the header. */
export interface Session {
  accounts: SessionAccount[];
}

/** POST /auth/start -> where to send the browser */
export interface AuthStartInput {
  intent: 'sign_in' | 'add' | 'reconnect';
  /** With `reconnect` */
  accountId?: string;
  /** A path of this app, with the account in it */
  returnTo: string;
}
export interface AuthStartResult {
  url: string;
}

/** POST /auth/sign-out -> Session */
export type SignOutInput = { accountId: string } | { all: true };
