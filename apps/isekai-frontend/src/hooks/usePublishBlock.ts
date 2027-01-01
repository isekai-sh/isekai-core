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

import { useCounts } from '@/hooks/useCounts';
import { useAccount } from '@/stores/session';

/** Why nothing can be published right now, as text beside the button. Undefined if it can. */
export function usePublishBlock(): string | undefined {
  const { needsReconnect } = useAccount();
  const isPaused = Boolean(useCounts().data?.paused);
  if (needsReconnect) return 'Reconnect DeviantArt first.';
  if (isPaused) return 'Posting is paused. Resume it first.';
  return undefined;
}
