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

import { create } from 'zustand';
import type { SessionAccount, SignOutInput } from '@isekai/shared/api';
import { accountInAddress } from '@/lib/account-address';
import { session } from '@/lib/api/session';
import { ApiError, errorText, onUnauthorized, setRequestAccount } from '@/lib/request';
import { rememberPage } from '@/lib/return-to';

interface SessionState {
  /** `failed`: the session could not be checked, which says nothing about being signed in. */
  status: 'loading' | 'ready' | 'signed_out' | 'failed';
  /** All accounts that are signed in in this browser */
  accounts: SessionAccount[];
  /** The account in the address of this tab. Null if it is not signed in or there is none. */
  account: SessionAccount | null;
  /** Why the last check failed. The accounts of an earlier one stay. */
  error: string | null;
  /** The session ended while the app was open. */
  hasExpired: boolean;
  /** Loads the accounts, or refreshes them in the background. Only a 401 signs out. */
  load: () => Promise<void>;
  /** Throws if the server did not do it. */
  signOut: (target: SignOutInput) => Promise<void>;
}

let pending: Promise<void> | null = null;

/** The same accounts for the whole tab, with the one of its address. */
function withAccounts(accounts: SessionAccount[]) {
  const name = accountInAddress()?.toLowerCase();
  const account = accounts.find(({ username }) => username.toLowerCase() === name) ?? null;
  // Before any page can send a request
  setRequestAccount(account?.id);
  return { accounts, account };
}

export const useSessionStore = create<SessionState>((set, get) => ({
  status: 'loading',
  accounts: [],
  account: null,
  error: null,
  hasExpired: false,

  load: () => {
    const load = async () => {
      // A refresh keeps the open page
      if (get().status !== 'ready') set({ status: 'loading' });
      try {
        const { accounts } = await session.get();
        set({ ...withAccounts(accounts), status: 'ready', error: null, hasExpired: false });
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          rememberPage();
          set({
            ...withAccounts([]),
            hasExpired: get().status === 'ready',
            status: 'signed_out',
            error: null,
          });
        } else {
          set({
            status: get().status === 'ready' ? 'ready' : 'failed',
            error: errorText(error),
          });
        }
      }
    };
    pending ??= load().finally(() => {
      pending = null;
    });
    return pending;
  },

  signOut: async (target) => {
    const { accounts } = await session.signOut(target);
    set({
      ...withAccounts(accounts),
      status: accounts.length > 0 ? 'ready' : 'signed_out',
      hasExpired: false,
    });
  },
}));

// Any request can be the first to notice that the session ended
onUnauthorized(() => {
  const { status, load } = useSessionStore.getState();
  if (status === 'ready') void load();
});

/** The account of this tab. Only for what is shown inside the frame, where there always is one. */
export function useAccount(): SessionAccount {
  const account = useSessionStore((state) => state.account);
  if (!account) throw new Error('This needs a signed-in account');
  return account;
}
