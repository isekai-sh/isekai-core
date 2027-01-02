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

import { useSyncExternalStore } from 'react';

/** The one width at which the frame changes: a sidebar, or a bar at the bottom */
const WIDE = '(min-width: 1024px)';

const ROOMY = '(min-width: 1280px)';

const subscribeTo = (media: string) => (onChange: () => void) => {
  const query = window.matchMedia(media);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
};
const subscribe = subscribeTo(WIDE);
const subscribeRoomy = subscribeTo(ROOMY);

/** True from 1280 px on. For a panel beside something that needs its room. */
export function useIsRoomy(): boolean {
  return useSyncExternalStore(subscribeRoomy, () => window.matchMedia(ROOMY).matches);
}

/** True from 1024 px on. For what has to be in another place, not only look different. */
export function useIsWide(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(WIDE).matches);
}
