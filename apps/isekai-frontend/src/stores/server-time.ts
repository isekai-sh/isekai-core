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
import { config } from '@/lib/api/server';
import { setServerTimeZone } from '@/lib/timezone';

interface ServerTimeState {
  /** Pages wait for `ready`: a time in the wrong zone is worse than none. */
  status: 'loading' | 'ready' | 'failed';
  load: () => Promise<void>;
}

export const useServerTimeStore = create<ServerTimeState>((set) => ({
  status: 'loading',

  load: async () => {
    set({ status: 'loading' });
    try {
      const { timezone } = await config.getInstance();
      if (!timezone) throw new Error('The server did not send its timezone');
      setServerTimeZone(timezone);
      set({ status: 'ready' });
    } catch {
      set({ status: 'failed' });
    }
  },
}));

// Initialize on app load
void useServerTimeStore.getState().load();
