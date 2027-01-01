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

/** Why a login did not work, by the code the server sends the browser back with. */
const TEXTS: Record<string, (name?: string) => { title: string; text: string }> = {
  access_denied: () => ({
    title: 'DeviantArt did not give access',
    text: 'Isekai needs your permission on DeviantArt to publish for you. Try again and choose Authorize there.',
  }),
  account_limit_reached: () => ({
    title: 'This server is full',
    text: 'It has as many DeviantArt accounts as it allows. Ask an admin of this server to make room.',
  }),
  already_added: (name) => ({
    title: name ? `${name} is already here` : 'This account is already here',
    text: `DeviantArt is still signed in as ${name ?? 'this account'}. Switch there first, then add again.`,
  }),
  invalid_state: () => ({
    title: 'This login is no longer valid',
    text: 'It took too long, or another one was started in a different tab. Try again from here.',
  }),
  missing_code: () => ({
    title: 'DeviantArt did not finish the login',
    text: 'Its answer was incomplete. Try again.',
  }),
  oauth_failed: () => ({
    title: 'The login did not work',
    text: 'DeviantArt could not be reached or refused the login. Try again in a minute.',
  }),
  session_ended: () => ({
    title: 'You were signed out meanwhile',
    text: 'Isekai was signed out in another tab during this login, so nothing changed. Sign in again.',
  }),
  session_expired: () => ({
    title: 'Please sign in again',
    text: 'You were signed out. After the login you continue where you left off. Being signed out does not stop scheduled posts.',
  }),
  team_invites_disabled: () => ({
    title: 'This server takes no new people',
    text: 'Ask an admin of this server to let you in, then try again.',
  }),
  too_many_accounts: () => ({
    title: 'Too many accounts are signed in here',
    text: 'Sign out of one of them in the account menu, then add this one again.',
  }),
  wrong_account: (name) => ({
    title: 'That was another account',
    text: `DeviantArt is signed in as ${name ?? 'another account'}, so nothing changed. Switch to the right account there, then try again.`,
  }),
};

export function loginError(code: string, name?: string | null): { title: string; text: string } {
  const text = Object.hasOwn(TEXTS, code) ? TEXTS[code] : TEXTS.oauth_failed;
  return text(name ?? undefined);
}

/** With these, trying again only works after switching to another account on DeviantArt. */
export const needsSwitch = (code: string) => code === 'already_added' || code === 'wrong_account';
