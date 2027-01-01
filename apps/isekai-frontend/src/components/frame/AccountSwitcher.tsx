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
import { Link, useLocation } from 'react-router-dom';
import { Check, ChevronDown, LogOut, Plus, Settings } from 'lucide-react';
import type { SessionAccount } from '@isekai/shared/api';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { useLogin } from '@/hooks/useLogin';
import { useLogout } from '@/hooks/useLogout';
import { addressInAccount, addressOf } from '@/lib/account-address';
import { cn } from '@/lib/utils';
import { useAccount, useSessionStore } from '@/stores/session';
import { AccountPicture } from './AccountPicture';

interface AccountSwitcherProps {
  /** Only the picture */
  compact?: boolean;
  /** More menu entries, for a narrow screen without a sidebar */
  children?: ReactNode;
}

/** Also for the entries of the frame. Large enough for a finger on a narrow screen. */
const ENTRIES =
  '[&_[role=menuitem]]:min-h-11 [&_[role=menuitem]]:gap-3 [&_[role=menuitem]]:px-3 lg:[&_[role=menuitem]]:min-h-9';
const number = (count: number) => count.toLocaleString('en-US');

/** What waits for the person in an account */
function Status({ account: { needsReconnect, toReview, failed } }: { account: SessionAccount }) {
  if (needsReconnect) return <span className="text-xs text-red-400">Reconnect needed</span>;
  if (toReview === 0 && failed === 0) return null;
  return (
    <span className="text-xs text-muted-foreground">
      {toReview > 0 && `${number(toReview)} to review`}
      {toReview > 0 && failed > 0 && ' · '}
      {failed > 0 && <span className="text-red-400">{number(failed)} failed</span>}
    </span>
  );
}

/** Whose pages these are, and the way to another account. Switching loads the page anew. */
export function AccountSwitcher({ compact = false, children }: AccountSwitcherProps) {
  const account = useAccount();
  const accounts = useSessionStore((state) => state.accounts);
  const load = useSessionStore((state) => state.load);
  const { pathname } = useLocation();
  const signOut = useLogout();
  const { start } = useLogin();

  const needsYou = accounts.find(
    ({ id, needsReconnect, failed }) => id !== account.id && (needsReconnect || failed > 0)
  );

  return (
    <DropdownMenu onOpenChange={(isOpen) => isOpen && void load()}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          aria-label={`Account ${account.username}`}
          title={needsYou && `Something failed in ${needsYou.username}`}
          className={cn('h-11 min-w-0 gap-2 px-2', !compact && 'w-full justify-start')}
        >
          <span className="relative">
            <AccountPicture account={account} className={compact ? 'h-8 w-8' : undefined} />
            {needsYou && (
              <span
                aria-hidden="true"
                className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border-2 border-background bg-red-400"
              />
            )}
          </span>
          {!compact && <span className="truncate">{account.username}</span>}
          <ChevronDown className={cn('text-muted-foreground', !compact && 'ml-auto')} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        collisionPadding={8}
        className={cn('w-[calc(100vw-1rem)] max-w-sm lg:w-72', ENTRIES)}
      >
        {accounts.map((other) => {
          const isOpen = other.id === account.id;
          const content = (
            <>
              <AccountPicture account={other} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium">{other.username}</span>
                <Status account={other} />
              </span>
              {isOpen && <Check aria-hidden="true" className="h-4 w-4 shrink-0 text-primary" />}
            </>
          );
          return isOpen ? (
            <DropdownMenuItem key={other.id} aria-current="true">
              {content}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem key={other.id} asChild>
              <a href={addressInAccount(other, pathname)}>{content}</a>
            </DropdownMenuItem>
          );
        })}
        <DropdownMenuItem
          onSelect={() => void start({ intent: 'add', returnTo: addressOf(account.username) })}
        >
          <Plus aria-hidden="true" className="mx-1.5" />
          Add another account
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {children ?? (
          <DropdownMenuItem asChild>
            <Link to="/settings/accounts">
              <Settings aria-hidden="true" className="mx-1.5" />
              Settings
            </Link>
          </DropdownMenuItem>
        )}
        {children && <DropdownMenuSeparator />}
        <DropdownMenuItem onSelect={() => void signOut({ accountId: account.id })}>
          <LogOut aria-hidden="true" className="mx-1.5" />
          <span className="truncate">Sign out of {account.username}</span>
        </DropdownMenuItem>
        {accounts.length > 1 && (
          <DropdownMenuItem onSelect={() => void signOut({ all: true })}>
            <LogOut aria-hidden="true" className="mx-1.5" />
            Sign out of all
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
