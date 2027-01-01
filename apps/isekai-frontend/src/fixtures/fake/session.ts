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

import type { AuthStartInput, Session, SessionAccount } from '@isekai/shared/api';
import type { World } from '../world';
import { FakeError, type Routes } from './server';

function sessionOf(world: World): Session {
  const accounts = world.accounts
    .filter(({ account }) => !world.signedOut.has(account.id))
    .map(({ account, posts }) => ({
      ...account,
      toReview: posts.filter(({ state }) => state === 'review').length,
      failed: posts.filter(({ state }) => state === 'failed').length,
    }));
  if (accounts.length === 0) throw new FakeError(401, 'Please sign in.');
  return { accounts };
}

const accountsOf = (world: World, isSignedIn: boolean) =>
  world.accounts
    .map(({ account }) => account)
    .filter(({ id }) => world.signedOut.has(id) !== isSignedIn);

export const sessionRoutes: Routes = {
  'GET /auth/session': ({ world }) => sessionOf(world),
  // DeviantArt agrees at once: to the account in the address, or to the next one
  'POST /auth/start': ({ world, body }) => {
    const { intent, accountId, returnTo } = body as AuthStartInput;
    const isPageOf = ({ username }: SessionAccount) => returnTo.startsWith(`/@${username}/`);
    if (intent === 'reconnect') {
      const account = accountsOf(world, true).find(({ id }) => id === accountId);
      if (account) account.needsReconnect = false;
      return { url: returnTo };
    }
    const others = accountsOf(world, false);
    const next = others.find(isPageOf) ?? others[0];
    if (!next) {
      const [{ username: name }] = accountsOf(world, true);
      const answer = { error: 'already_added', intent, name, returnTo };
      return { url: `/callback?${new URLSearchParams(answer)}` };
    }
    world.signedOut.delete(next.id);
    return { url: isPageOf(next) ? returnTo : `/@${next.username}/` };
  },
  'POST /auth/sign-out': ({ world, body }) => {
    for (const { account } of world.accounts) {
      if (body.all || body.accountId === account.id) world.signedOut.add(account.id);
    }
    return world.signedOut.size === world.accounts.length ? { accounts: [] } : sessionOf(world);
  },
};
