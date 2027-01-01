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

import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { notify } from '@/components/shared/notify';
import { useLogout } from '@/hooks/useLogout';
import { addressOf } from '@/lib/account-address';
import { session } from '@/lib/api/session';
import { errorText } from '@/lib/request';
import { useAccount, useSessionStore } from '@/stores/session';

interface AccountSwitcherProps {
  /** Only the picture */
  compact?: boolean;
  /** More menu entries, for a narrow screen without a sidebar */
  children?: ReactNode;
}

/** Whose pages these are, and the way to another account. Switching loads the page anew. */
export function AccountSwitcher({ compact = false, children }: AccountSwitcherProps) {
  const account = useAccount();
  const accounts = useSessionStore((state) => state.accounts);
  const signOut = useLogout();

  const add = async () => {
    try {
      const { url } = await session.start({
        intent: 'add',
        returnTo: addressOf(account.username),
      });
      window.location.assign(url);
    } catch (error) {
      notify(errorText(error), { tone: 'error' });
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" aria-label={`Account ${account.username}`} className="px-2">
          {account.picture ? (
            <img src={account.picture} alt="" className="h-6 w-6 rounded-full" />
          ) : (
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-secondary">
              {account.username[0]?.toUpperCase()}
            </span>
          )}
          {!compact && <span className="truncate">{account.username}</span>}
          <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        {accounts.map((other) => (
          <DropdownMenuItem key={other.id} asChild>
            <a
              href={addressOf(other.username)}
              aria-current={other.id === account.id ? 'true' : undefined}
              className="flex justify-between gap-2"
            >
              <span className="truncate font-medium">{other.username}</span>
              <span className="text-muted-foreground">
                {other.needsReconnect ? 'Reconnect needed' : `${other.toReview} to review`}
              </span>
            </a>
          </DropdownMenuItem>
        ))}
        <DropdownMenuItem onSelect={() => void add()}>Add another account</DropdownMenuItem>
        {children && <DropdownMenuSeparator />}
        {children}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void signOut({ accountId: account.id })}>
          Sign out of {account.username}
        </DropdownMenuItem>
        {accounts.length > 1 && (
          <DropdownMenuItem onSelect={() => void signOut({ all: true })}>
            Sign out of all
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
