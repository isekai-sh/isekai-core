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

import { useEffect, useState } from 'react';
import type { AuthStartInput } from '@isekai/shared/api';
import { notify } from '@/components/shared/notify';
import { session } from '@/lib/api/session';
import { errorText } from '@/lib/request';

/** Goes to DeviantArt to sign in, to add an account or to reconnect one. */
export function useLogin() {
  const [isStarting, setStarting] = useState(false);

  // Back from DeviantArt can show this page as it was left
  useEffect(() => {
    const reset = () => setStarting(false);
    window.addEventListener('pageshow', reset);
    return () => window.removeEventListener('pageshow', reset);
  }, []);

  const start = async (input: AuthStartInput) => {
    setStarting(true);
    try {
      const { url } = await session.start(input);
      window.location.assign(url);
    } catch (error) {
      setStarting(false);
      notify(`DeviantArt could not be opened. ${errorText(error)}`, { tone: 'error' });
    }
  };
  return { start, isStarting };
}
