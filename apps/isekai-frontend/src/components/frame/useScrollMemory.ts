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

import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

/** How long Back waits for the list to be as long as it was */
const PATIENCE_MS = 2_000;

/**
 * A new page starts at the top. Back returns to where the page was left. Opening a post, a search
 * or a filter changes only the query and leaves the page where it is.
 */
export function useScrollMemory(): void {
  const { key, pathname } = useLocation();
  const type = useNavigationType();
  const places = useRef(new Map<string, number>());
  const shown = useRef(pathname);

  useEffect(() => {
    // The browser would do it too early, before the list is there
    window.history.scrollRestoration = 'manual';
  }, []);

  useLayoutEffect(() => {
    const isNewPage = shown.current !== pathname;
    shown.current = pathname;
    const place = type === 'POP' ? (places.current.get(key) ?? 0) : 0;
    let frame = 0;
    if (isNewPage) {
      const end = performance.now() + PATIENCE_MS;
      const restore = () => {
        window.scrollTo(0, place);
        if (window.scrollY < place && performance.now() < end) {
          frame = requestAnimationFrame(restore);
        }
      };
      restore();
    }
    const giveUp = () => cancelAnimationFrame(frame);
    const remember = () => places.current.set(key, window.scrollY);
    remember();
    window.addEventListener('scroll', remember, { passive: true });
    window.addEventListener('wheel', giveUp, { passive: true });
    window.addEventListener('touchmove', giveUp, { passive: true });
    return () => {
      giveUp();
      window.removeEventListener('scroll', remember);
      window.removeEventListener('wheel', giveUp);
      window.removeEventListener('touchmove', giveUp);
    };
  }, [key, pathname, type]);
}
