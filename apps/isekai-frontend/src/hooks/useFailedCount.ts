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

import { useQuery } from '@tanstack/react-query';
import { deviations } from '@/lib/api';

const REFRESH_INTERVAL = 60000; // 60 seconds

/** How many posts wait on the Failed page. Undefined until it is known. */
export function useFailedCount(): number | undefined {
  const { data } = useQuery({
    queryKey: ['deviations', 'failed', 'count'],
    queryFn: () => deviations.list({ status: 'failed', limit: 1 }),
    select: ({ total }) => total,
    refetchInterval: REFRESH_INTERVAL,
  });
  return data;
}
