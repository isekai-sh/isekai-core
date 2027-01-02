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

import { useLayoutEffect } from 'react';
import { create } from 'zustand';

const KEY = 'isekai:menu-is-small';

function wasSmall(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

interface FrameState {
  /** The page has all the room: no bar on top and no margins */
  isFull: boolean;
  /** The menu at the side shows only its icons. Kept in this browser. */
  isMenuSmall: boolean;
  toggleMenu(): void;
}

export const useFrame = create<FrameState>((set, get) => ({
  isFull: false,
  isMenuSmall: wasSmall(),
  toggleMenu: () => {
    const isMenuSmall = !get().isMenuSmall;
    set({ isMenuSmall });
    try {
      localStorage.setItem(KEY, isMenuSmall ? '1' : '0');
    } catch {
      // It then lasts until the page is closed
    }
  },
}));

/** For a page that shows one thing as large as the window allows. */
export function useFullPage(isFull: boolean): void {
  useLayoutEffect(() => {
    if (!isFull) return;
    useFrame.setState({ isFull: true });
    return () => useFrame.setState({ isFull: false });
  }, [isFull]);
}
