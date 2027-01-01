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
      <div
        className={
          kind === 'grid'
            ? 'grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6'
            : 'space-y-3'
        }
      >
        {Array.from({ length: count }, (_, index) => (
          <Skeleton key={index} className={kind === 'grid' ? 'aspect-square' : 'h-14'} />
        ))}
      </div>
    </div>
  );
}
