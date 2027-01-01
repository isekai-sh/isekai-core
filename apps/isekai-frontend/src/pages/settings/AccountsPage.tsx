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

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useLogout } from '@/hooks/useLogout';
import { addressOf } from '@/lib/account-address';
import { session } from '@/lib/api/session';
import { errorText } from '@/lib/request';
import { useAccount, useSessionStore } from '@/stores/session';
import { Section } from './Section';

/** The accounts signed in in this browser, and whether DeviantArt still lets them post. */
export default function AccountsPage() {
  const current = useAccount();
  const accounts = useSessionStore((state) => state.accounts);
  const signOut = useLogout();
  const [error, setError] = useState<string | null>(null);

  const start = async (intent: 'add' | 'reconnect', accountId?: string) => {
    setError(null);
    try {
      const { url } = await session.start({
        intent,
        accountId,
        returnTo: addressOf(current.username, '/settings/accounts'),
      });
      window.location.assign(url);
    } catch (reason) {
      setError(errorText(reason));
    }
  };

  return (
    <Section
      title="Accounts signed in here"
      text="Each one is a DeviantArt account. Its posts, automations and keys are its own."
      action={
        <Button variant="outline" className="min-h-11 lg:min-h-9" onClick={() => void start('add')}>
          Add another account
        </Button>
      }
    >
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <ul className="divide-y">
        {accounts.map((account) => (
          <li
            key={account.id}
            className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0"
          >
            {account.picture ? (
              <img src={account.picture} alt="" className="h-10 w-10 shrink-0 rounded-full" />
            ) : (
              <span
                aria-hidden="true"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-secondary font-medium"
              >
                {account.username[0]?.toUpperCase()}
              </span>
            )}
            <div className="min-w-0 flex-1 basis-40">
              <p className="truncate text-sm font-medium">
                {account.username}
                {account.id === current.id && (
                  <span className="ml-2 font-normal text-muted-foreground">this tab</span>
                )}
              </p>
              <p className="text-sm text-muted-foreground">
                {account.isAdmin ? 'Admin' : 'Member'}
                {' · '}
                {account.needsReconnect ? (
                  <span className="text-amber-400">Reconnect needed: nothing posts until then</span>
                ) : (
                  'DeviantArt connected'
                )}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {account.needsReconnect && (
                <Button
                  className="min-h-11 lg:min-h-9"
                  onClick={() => void start('reconnect', account.id)}
                >
                  Reconnect {account.username}
                </Button>
              )}
              {account.id !== current.id && (
                <Button variant="outline" className="min-h-11 lg:min-h-9" asChild>
                  <a href={addressOf(account.username, '/settings/accounts')}>Open</a>
                </Button>
              )}
              <Button
                variant="ghost"
                className="min-h-11 lg:min-h-9"
                aria-label={`Sign out of ${account.username}`}
                onClick={() => void signOut({ accountId: account.id })}
              >
                Sign out
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <p className="text-sm text-muted-foreground">
        To add a second account, first sign out of DeviantArt in this browser, or sign in there as
        the other account. Otherwise DeviantArt offers the same one again.
      </p>
      {accounts.length > 1 && (
        <Button
          variant="outline"
          className="min-h-11 lg:min-h-9"
          onClick={() => void signOut({ all: true })}
        >
          Sign out of all accounts
        </Button>
      )}
    </Section>
  );
}
