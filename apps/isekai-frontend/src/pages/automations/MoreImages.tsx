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

import { Link } from 'react-router-dom';
import { useAddImages } from '@/components/add/add-images';
import { Button } from '@/components/ui/button';
import { useCounts } from '@/hooks/useCounts';
import { cn } from '@/lib/utils';

/** What helps when Ready is empty: the images that wait in Review, or else new ones. */
export function MoreImages({ className }: { className?: string }) {
  const openAddImages = useAddImages((state) => state.open);
  const waiting = useCounts().data?.review.total ?? 0;
  const look = { variant: 'outline', size: 'sm', className: cn('h-11 sm:h-8', className) } as const;
  return waiting > 0 ? (
    <Button asChild {...look}>
      <Link to="/review">
        Review {waiting.toLocaleString('en-US')} {waiting === 1 ? 'image' : 'images'}
      </Link>
    </Button>
  ) : (
    <Button type="button" {...look} onClick={() => openAddImages()}>
      Add images
    </Button>
  );
}
