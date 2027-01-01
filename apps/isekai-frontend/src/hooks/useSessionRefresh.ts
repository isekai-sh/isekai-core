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

import { useEffect } from 'react';
import { useSessionStore } from '@/stores/session';

const REFRESH_INTERVAL_MS = 5 * 60_000;
/** While the session could not be loaded, for example during a restart of the server. */
const RETRY_INTERVAL_MS = 15_000;
/** Switching between windows does not need a request every time. */
const MIN_AGE_MS = 30_000;

/** Loads the accounts, and keeps them and their DeviantArt connection current in an open tab. */
export function useSessionRefresh(): void {
  const isSignedIn = useSessionStore((state) => state.status === 'ready');
  const hasFailed = useSessionStore((state) => state.status === 'failed');
  const load = useSessionStore((state) => state.load);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!isSignedIn && !hasFailed) return;
    let lastRefresh = Date.now();
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      lastRefresh = Date.now();
      void load();
    };
    const refreshIfOld = () => {
      if (Date.now() - lastRefresh >= (hasFailed ? 0 : MIN_AGE_MS)) refresh();
    };

    const timer = setInterval(refresh, hasFailed ? RETRY_INTERVAL_MS : REFRESH_INTERVAL_MS);
    window.addEventListener('focus', refreshIfOld);
    document.addEventListener('visibilitychange', refreshIfOld);
    // Back can show a page as it was left, also of an account that was signed out since
    const refreshIfRestored = (event: PageTransitionEvent) => event.persisted && refresh();
    window.addEventListener('pageshow', refreshIfRestored);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refreshIfOld);
      document.removeEventListener('visibilitychange', refreshIfOld);
      window.removeEventListener('pageshow', refreshIfRestored);
    };
  }, [isSignedIn, hasFailed, load]);
}
