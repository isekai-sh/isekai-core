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

import { useEffect, useRef, type MouseEvent, type PointerEvent } from 'react';
import { create } from 'zustand';

const LONG_PRESS_MS = 450;
/** A finger that moves further is scrolling. */
const MOVE_LIMIT = 10;

/** Whether something is selected. SelectionBar says so while it is on the page. */
const useSelecting = create<{ bars: number }>(() => ({ bars: 0 }));

/** For SelectionBar: from now on a tap selects instead of opening. */
export function useAnnounceSelection(isActive: boolean): void {
  useEffect(() => {
    if (!isActive) return;
    useSelecting.setState(({ bars }) => ({ bars: bars + 1 }));
    return () => useSelecting.setState(({ bars }) => ({ bars: bars - 1 }));
  }, [isActive]);
}

/**
 * For the button that opens a post. With a mouse it always opens. With a finger a long press
 * selects, and while something is selected so does a tap.
 */
export function useTouchSelect(
  onOpen: () => void,
  onToggle?: (event: { shiftKey: boolean }) => void
) {
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const start = useRef<{ x: number; y: number } | null>(null);
  const isHandled = useRef(false);
  const stop = () => clearTimeout(timer.current);
  useEffect(() => stop, []);

  return {
    onPointerDown: (event: PointerEvent) => {
      isHandled.current = false;
      start.current = null;
      if (event.pointerType !== 'touch' || !onToggle) return;
      start.current = { x: event.clientX, y: event.clientY };
      stop();
      timer.current = setTimeout(() => {
        isHandled.current = true;
        onToggle({ shiftKey: false });
      }, LONG_PRESS_MS);
    },
    onPointerMove: (event: PointerEvent) => {
      const from = start.current;
      if (from && Math.hypot(event.clientX - from.x, event.clientY - from.y) > MOVE_LIMIT) stop();
    },
    onPointerUp: stop,
    onPointerCancel: stop,
    // The menu of the browser for pictures would open on a long press
    onContextMenu: (event: MouseEvent) => {
      if (start.current) event.preventDefault();
    },
    onClick: () => {
      const isTouch = start.current !== null;
      start.current = null;
      if (isHandled.current) {
        // The end of the long press
        isHandled.current = false;
        return;
      }
      if (isTouch && onToggle && useSelecting.getState().bars > 0) onToggle({ shiftKey: false });
      else onOpen();
    },
  };
}
