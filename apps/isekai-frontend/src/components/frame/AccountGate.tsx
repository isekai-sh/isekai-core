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

import { useEffect, type ReactNode } from 'react';
import { ErrorState } from '@/components/ErrorState';
import { Button } from '@/components/ui/button';
import {
  accountInAddress,
  addressOf,
  lastAccountId,
  leaveTo,
  rememberAccount,
} from '@/lib/account-address';
import { session } from '@/lib/api/session';
import { errorText } from '@/lib/request';
import { notify } from '@/components/shared/notify';
import { useServerTimeStore } from '@/stores/server-time';
import { useSessionStore } from '@/stores/session';

const Loading = () => (
  <div className="flex h-screen items-center justify-center" role="status">
    <div className="h-8 w-8 animate-spin rounded-full border-b-2 border-primary" />
    <span className="sr-only">Loading</span>
  </div>
);

/** The page that is open, for the same page of another account. */
const openPage = () => window.location.pathname + window.location.search + window.location.hash;

/**
 * Shows the pages only when it is certain whose they are. Without an account in the address it
 * opens the one used last. It never falls back to another account than the address names.
 */
export function AccountGate({ children }: { children: ReactNode }) {
  const { status, accounts, account, error, hasExpired, load } = useSessionStore();
  const { status: serverTime, load: loadServerTime } = useServerTimeStore();
  const isReady = status === 'ready';
  const accountId = account?.id;

  // An outage at the start also hits the server's settings. Load them when the session is back.
  useEffect(() => {
    if (isReady && useServerTimeStore.getState().status === 'failed') void loadServerTime();
  }, [isReady, loadServerTime]);

  useEffect(() => {
    if (accountId) rememberAccount(accountId);
  }, [accountId]);

  const named = accountInAddress();
  const target = named
    ? undefined
    : (accounts.find(({ id }) => id === lastAccountId()) ?? accounts[0]);
  useEffect(() => {
    // The login and the pages of an account are not below each other, so load them anew
    if (status === 'signed_out') leaveTo(hasExpired ? '/login?error=session_expired' : '/login');
    else if (target) leaveTo(addressOf(target.username, openPage()));
  }, [status, hasExpired, target]);

  // A server that does not answer is no reason to sign in again
  if (status === 'failed') {
    return (
      <div className="flex h-screen">
        <ErrorState
          title="Isekai could not be loaded"
          error={new Error(error ?? undefined)}
          onRetry={load}
        />
      </div>
    );
  }
  if (!isReady || target || serverTime === 'loading') return <Loading />;
  if (!account) return <SignInAgain username={named ?? ''} others={accounts} />;
  if (serverTime === 'failed') {
    return (
      <div className="flex h-screen">
        <ErrorState
          title="Isekai could not be loaded"
          error={new Error("The server's settings are missing, so times cannot be shown.")}
          onRetry={loadServerTime}
        />
      </div>
    );
  }
  return <>{children}</>;
}

/** For an address of an account that is not signed in here. */
function SignInAgain({ username, others }: { username: string; others: { username: string }[] }) {
  const signIn = async () => {
    try {
      const { url } = await session.start({ intent: 'add', returnTo: openPage() });
      window.location.assign(url);
    } catch (error) {
      notify(errorText(error), { tone: 'error' });
    }
  };
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 p-4">
      <h1 className="text-xl font-semibold">{username} is not signed in here</h1>
      <p className="text-sm text-muted-foreground">
        Sign in to this account again, or open another one.
      </p>
      <Button onClick={() => void signIn()}>Sign in to {username}</Button>
      {others.map((other) => (
        <Button key={other.username} variant="outline" asChild>
          <a href={addressOf(other.username)}>Open {other.username}</a>
        </Button>
      ))}
    </main>
  );
}
