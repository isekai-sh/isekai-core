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

import { toast } from '@/hooks/use-toast';
import { errorText } from '@/lib/request';
import { leaveTo } from '@/lib/account-address';
import type { SignOutInput } from '@isekai/shared/api';
import { useSessionStore } from '@/stores/session';

/**
 * Signs out one account or all, and opens another one or the login. If it fails, they stay signed
 * in and the person is told.
 */
export function useLogout(): (target: SignOutInput) => Promise<void> {
  const signOut = useSessionStore((state) => state.signOut);
  return async (target) => {
    try {
      await signOut(target);
    } catch (error) {
      toast({
        title: 'You are still signed in',
        description: `Signing out failed. ${errorText(error)}`,
        variant: 'destructive',
      });
      return;
    }
    leaveTo('/');
  };
}
