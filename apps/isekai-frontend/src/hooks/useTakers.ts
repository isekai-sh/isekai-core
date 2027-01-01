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
import { automations } from '@/lib/api/automations';
import { automationKeys } from '@/lib/query-keys';

/**
 * Names of the automations that are on, which can take any Ready image. Undefined while that is
 * not known, so that nobody reads "only when you schedule it" by mistake.
 */
export function useTakers(isNeeded = true): string[] | undefined {
  const { data } = useQuery({
    queryKey: automationKeys.list,
    queryFn: automations.list,
    enabled: isNeeded,
    staleTime: 60_000,
  });
  return data?.automations?.filter(({ on }) => on).map(({ name }) => name);
}
