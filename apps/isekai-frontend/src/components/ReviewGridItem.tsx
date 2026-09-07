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

import { FileImage } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import { fallbackImageToOriginal, selectImageVariant, ImageSize } from '@/lib/image';
import type { Deviation } from '@isekai/shared';

interface ReviewGridItemProps {
  deviation: Deviation;
  isSelected: boolean;
  isFocused: boolean;
  viewMode: 'grid' | 'list';
  onToggleSelect: () => void;
  onFocus: () => void;
  selectable?: boolean;
}

export function ReviewGridItem({
  deviation,
  isSelected,
  isFocused,
  viewMode,
  onToggleSelect,
  onFocus,
  selectable = true,
}: ReviewGridItemProps) {
  const qaRejected = deviation.generationQa?.approved === false;
  const firstQaReason = deviation.generationQa?.reasons[0]?.text;

  if (viewMode === 'list') {
    return (
      <div
        className={cn(
          'relative flex items-center gap-3 rounded overflow-hidden cursor-pointer transition-all p-2',
          isSelected && 'bg-primary text-primary-foreground',
          !isSelected && isFocused && 'bg-primary/20',
          !isSelected && !isFocused && 'hover:bg-muted/50'
        )}
        onClick={onFocus}
      >
        {/* Checkbox */}
        {selectable && (
          <div
            className="flex-shrink-0"
            onClick={(e) => {
              e.stopPropagation();
              onToggleSelect();
            }}
          >
            <Checkbox
              checked={isSelected}
              className={cn(
                !isSelected && 'border-muted-foreground/50 data-[state=unchecked]:bg-muted'
              )}
            />
          </div>
        )}

        {/* Thumbnail */}
        <div className="flex-shrink-0 w-16 h-16 rounded overflow-hidden bg-muted">
          {deviation.files?.[0]?.storageUrl ? (
            <img
              src={selectImageVariant(deviation.files[0], ImageSize.XS)}
              alt={deviation.title}
              className="w-full h-full object-cover"
              loading="lazy"
              decoding="async"
              onError={(event) =>
                fallbackImageToOriginal(event.currentTarget, deviation.files?.[0]?.storageUrl ?? '')
              }
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center">
              <FileImage className="h-6 w-6 text-muted-foreground" />
            </div>
          )}
        </div>

        {/* Title and tags */}
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium truncate">{deviation.title}</p>
          {qaRejected ? (
            <div className="mt-1 flex min-w-0 items-center gap-2">
              <Badge variant="secondary" className="shrink-0 text-xs">
                QA rejected
              </Badge>
              {firstQaReason && (
                <p
                  className={cn(
                    'truncate text-xs',
                    isSelected ? 'text-primary-foreground/80' : 'text-muted-foreground'
                  )}
                >
                  {firstQaReason}
                </p>
              )}
            </div>
          ) : deviation.tags.length > 0 ? (
            <p
              className={cn(
                'text-xs truncate',
                isSelected ? 'text-primary-foreground/80' : 'text-muted-foreground'
              )}
            >
              {deviation.tags.length} tag
              {deviation.tags.length !== 1 ? 's' : ''}
            </p>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn('relative aspect-square rounded overflow-hidden cursor-pointer transition-all')}
      onClick={onFocus}
    >
      {/* Selection overlay */}
      {isSelected && <div className="absolute inset-0 bg-primary/50 z-10 pointer-events-none" />}

      {/* Focused overlay */}
      {!isSelected && isFocused && (
        <div className="absolute inset-0 bg-primary/20 z-10 pointer-events-none" />
      )}

      {/* Thumbnail image */}
      {deviation.files?.[0]?.storageUrl ? (
        <img
          src={selectImageVariant(deviation.files[0], ImageSize.MD)}
          alt={deviation.title}
          className="w-full h-full object-cover absolute inset-0"
          loading="lazy"
          decoding="async"
          onError={(event) =>
            fallbackImageToOriginal(event.currentTarget, deviation.files?.[0]?.storageUrl ?? '')
          }
        />
      ) : (
        <div className="w-full h-full bg-muted flex items-center justify-center absolute inset-0">
          <FileImage className="h-8 w-8 text-muted-foreground" />
        </div>
      )}

      {/* Checkbox overlay */}
      {selectable && (
        <div
          className="absolute top-2 left-2 z-20"
          onClick={(e) => {
            e.stopPropagation();
            onToggleSelect();
          }}
        >
          <Checkbox
            checked={isSelected}
            className={cn('bg-background', !isSelected && 'border-muted-foreground/50')}
          />
        </div>
      )}

      {/* Tag indicator */}
      {deviation.tags.length > 0 && (
        <div className="absolute top-2 right-2 z-20">
          <Badge variant="secondary" className="text-xs">
            {deviation.tags.length} tag{deviation.tags.length !== 1 ? 's' : ''}
          </Badge>
        </div>
      )}

      {qaRejected && (
        <div className="absolute bottom-2 left-2 right-2 z-20">
          <Badge variant="secondary" className="max-w-full text-xs shadow-sm">
            QA rejected
          </Badge>
        </div>
      )}
    </div>
  );
}
