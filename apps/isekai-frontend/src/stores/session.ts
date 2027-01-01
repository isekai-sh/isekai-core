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
import type { User } from '@isekai/shared';
import { auth } from '@/lib/api';
import { ApiError, errorText, onUnauthorized } from '@/lib/request';
import { rememberPage } from '@/lib/return-to';

// Extended user type with instance role
interface ExtendedUser extends User {
  instanceRole?: 'admin' | 'member';
  isAdmin?: boolean;
}

interface AuthState {
  user: ExtendedUser | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  isAdmin: boolean;
  /** Why the session could not be checked. It says nothing about being logged in. */
  error: string | null;
  /** The session ended while the app was open. */
  sessionExpired: boolean;
  /** Loads the user, or refreshes it in the background. Only a 401 logs out. */
  fetchUser: () => Promise<void>;
  /** Throws if the server did not end the session. */
  logout: () => Promise<void>;
  setUser: (user: ExtendedUser | null) => void;
}

const SIGNED_OUT = {
  user: null,
  isAuthenticated: false,
  isAdmin: false,
  isLoading: false,
  error: null,
};
const isUnauthorized = (error: unknown) => error instanceof ApiError && error.status === 401;

let pending: Promise<void> | null = null;

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  isAuthenticated: false,
  isLoading: true,
  isAdmin: false,
  error: null,
  sessionExpired: false,

  fetchUser: () => {
    const load = async () => {
      // A refresh keeps the open page
      if (!get().isAuthenticated) set({ isLoading: true });
      try {
        const user = (await auth.getMe()) as ExtendedUser;
        set({
          user,
          isAuthenticated: true,
          isAdmin: user.isAdmin === true,
          isLoading: false,
          error: null,
          sessionExpired: false,
        });
      } catch (error) {
        if (isUnauthorized(error)) {
          rememberPage();
          set({ ...SIGNED_OUT, sessionExpired: get().isAuthenticated });
        } else {
          set({ isLoading: false, error: errorText(error) });
        }
      }
    };
    pending ??= load().finally(() => {
      pending = null;
    });
    return pending;
  },

  logout: async () => {
    try {
      await auth.logout();
    } catch (error) {
      if (!isUnauthorized(error)) throw error;
    }
    set({ ...SIGNED_OUT, sessionExpired: false });
  },

  setUser: (user) => {
    set({
      user,
      isAuthenticated: !!user,
      isAdmin: user?.isAdmin === true,
      isLoading: false,
    });
  },
}));

// Any request can be the first to notice that the session ended
onUnauthorized(() => {
  const { isAuthenticated, fetchUser } = useAuthStore.getState();
  if (isAuthenticated) void fetchUser();
});

// Initialize auth on app load
useAuthStore.getState().fetchUser();
