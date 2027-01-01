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
import type { SessionAccount } from '@isekai/shared/api';
import { ErrorState } from '@/components/ErrorState';
import { Button } from '@/components/ui/button';
import {
  accountInAddress,
  addressOf,
  lastAccountId,
  leaveTo,
  openAddress,
  rememberAccount,
} from '@/lib/account-address';
import { useLogin } from '@/hooks/useLogin';
import { accountColor } from '@/lib/account-color';
import { loginAddress } from '@/lib/return-to';
import { useServerTimeStore } from '@/stores/server-time';
import { useSessionStore } from '@/stores/session';
import { AccountPicture } from './AccountPicture';

const Loading = () => (
  <div className="flex h-screen items-center justify-center" role="status">
    <div className="h-8 w-8 animate-spin rounded-full border-b-2 border-primary" />
    <span className="sr-only">Loading</span>
  </div>
);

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
    if (status === 'signed_out') leaveTo(loginAddress(hasExpired ? 'session_expired' : undefined));
    else if (target) leaveTo(addressOf(target.username, openAddress()));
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
  return (
    <>
      {/* Tells tabs of different accounts apart at a glance */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-x-0 top-0 z-50 h-[3px]"
        style={{ backgroundColor: accountColor(account.id, accounts) }}
      />
      {children}
    </>
  );
}

/** For an address of an account that is not signed in here, or was signed out in another tab. */
function SignInAgain({ username, others }: { username: string; others: SessionAccount[] }) {
  const { start, isStarting } = useLogin();
  useEffect(() => {
    document.title = `Sign in to ${username} · Isekai`;
  }, [username]);

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-4 p-4">
      <h1 className="text-xl font-semibold [overflow-wrap:anywhere]">
        {username} is not signed in here
      </h1>
      <p className="text-sm text-muted-foreground">
        Sign in to this account again to go on with this page. Being signed out here does not stop
        scheduled posts.
      </p>
      <Button
        size="lg"
        className="h-auto min-h-11 whitespace-normal [overflow-wrap:anywhere]"
        disabled={isStarting}
        onClick={() => void start({ intent: 'add', returnTo: openAddress() })}
      >
        Sign in to {username}
      </Button>
      {others.length > 0 && (
        <nav aria-label="Other accounts" className="mt-4">
          <h2 className="mb-2 text-sm text-muted-foreground">Or go to another account</h2>
          <ul className="divide-y rounded-md border">
            {others.map((other) => (
              <li key={other.id}>
                <a
                  href={addressOf(other.username)}
                  className="flex min-h-11 items-center gap-3 px-3 py-2 text-sm font-medium hover:bg-secondary"
                >
                  <AccountPicture account={other} />
                  <span className="truncate">Open {other.username}</span>
                </a>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </main>
  );
}
