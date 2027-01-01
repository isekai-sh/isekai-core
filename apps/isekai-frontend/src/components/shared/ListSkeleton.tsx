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
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

/** While a list loads for the first time. A fast answer never shows it. */
export function ListSkeleton({ kind, count = 12 }: { kind: 'grid' | 'rows'; count?: number }) {
  const [isSlow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 150);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div role="status" className={cn(!isSlow && 'invisible')}>
      <span className="sr-only">Loading</span>
      {kind === 'grid' ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
          {Array.from({ length: count }, (_, index) => (
            <Skeleton key={index} className="aspect-[1/1.15] rounded-lg" />
          ))}
        </div>
      ) : (
        Array.from({ length: count }, (_, index) => (
          <div key={index} className="flex min-h-[72px] items-center gap-3 border-b px-1">
            <Skeleton className="h-14 w-14 shrink-0 rounded" />
            <div className="w-full space-y-2">
              <Skeleton className="h-4 w-2/5" />
              <Skeleton className="h-3 w-3/5" />
            </div>
          </div>
        ))
      )}
    </div>
  );
}
