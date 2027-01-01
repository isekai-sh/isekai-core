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

import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CalendarClock,
  FileImage,
  MoreHorizontal,
  RotateCcw,
  SearchCheck,
  Trash2,
  Undo2,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { TableCell, TableRow } from '@/components/ui/table';
import { describeFailure } from '@/lib/failure-reason';
import { fallbackImageToOriginal, ImageSize, selectImageVariant } from '@/lib/image';
import type { Deviation } from '@isekai/shared';

interface FailedTableRowProps {
  deviation: Deviation;
  username: string | undefined;
  isSelected: boolean;
  isBusy: boolean;
  onSelect: () => void;
  onRetry: () => void;
  onSchedule: () => void;
  onReturnToDraft: () => void;
  onDelete: () => void;
  /** For a deviation that may be live: open the questions about it. */
  onCheck: () => void;
}

const formatFailedAt = (failedAt: string | null | undefined) =>
  failedAt
    ? new Date(failedAt).toLocaleString('en-US', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : 'Unknown';

export function FailedTableRow({
  deviation,
  username,
  isSelected,
  isBusy,
  onSelect,
  onRetry,
  onSchedule,
  onReturnToDraft,
  onDelete,
  onCheck,
}: FailedTableRowProps) {
  const [previewOpen, setPreviewOpen] = useState(false);
  const { title, mayBeLive } = deviation;
  const files = deviation.files ?? [];
  const cover = files[0];
  const failedAt = formatFailedAt(deviation.failedAt);

  const handleRowClick = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    // Clicks in the menu and the preview bubble up here although they are outside of the row
    const isInRow = e.currentTarget.contains(target);
    if (isInRow && !mayBeLive && !target.closest('button, a')) onSelect();
  };

  return (
    <TableRow
      className={mayBeLive ? 'h-[68px]' : 'h-[68px] cursor-pointer'}
      onClick={handleRowClick}
    >
      <TableCell className="py-2 pl-4 text-center">
        <Checkbox
          checked={isSelected}
          onCheckedChange={onSelect}
          disabled={mayBeLive}
          aria-label={mayBeLive ? `${title} must be checked first` : `Select ${title}`}
        />
      </TableCell>

      <TableCell className="py-2">
        <button
          type="button"
          aria-label={`Show ${title}`}
          disabled={!cover?.storageUrl}
          onClick={() => setPreviewOpen(true)}
          className="w-14 h-14 rounded overflow-hidden bg-muted flex items-center justify-center flex-shrink-0 hover:opacity-80 transition-opacity"
        >
          {cover?.storageUrl ? (
            <img
              src={selectImageVariant(cover, ImageSize.XS)}
              alt=""
              className="w-full h-full object-cover object-center"
              loading="lazy"
              decoding="async"
              onError={(event) => fallbackImageToOriginal(event.currentTarget, cover.storageUrl)}
            />
          ) : (
            <FileImage className="h-5 w-5 text-muted-foreground" />
          )}
        </button>
        <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
          <DialogContent className="max-w-4xl">
            <DialogTitle className="truncate pr-6">{title}</DialogTitle>
            <DialogDescription className="sr-only">The original image</DialogDescription>
            <img
              src={cover?.storageUrl}
              alt={title}
              className="max-h-[80vh] mx-auto object-contain"
            />
          </DialogContent>
        </Dialog>
      </TableCell>

      <TableCell className="py-2 min-w-0 w-full">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Link
            to={`/deviations/${deviation.id}`}
            className="font-medium break-words hover:underline [overflow-wrap:anywhere]"
          >
            {title}
          </Link>
          {mayBeLive && (
            <Badge variant="secondary" className="text-xs shrink-0">
              May be live
            </Badge>
          )}
        </div>
        <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
          {mayBeLive
            ? 'DeviantArt never confirmed this one. It may already be in your gallery.'
            : describeFailure(deviation.errorMessage)}
        </p>
        <p className="text-xs text-muted-foreground">
          {[username && `@${username}`, files.length > 1 && `${files.length} images`]
            .filter(Boolean)
            .join(' · ')}
          <span className="md:hidden">{` · ${failedAt}`}</span>
        </p>
      </TableCell>

      <TableCell className="hidden py-2 md:table-cell">
        <span className="text-sm text-muted-foreground whitespace-nowrap">{failedAt}</span>
      </TableCell>

      <TableCell className="py-2 pr-4">
        <div className="flex items-center justify-end gap-1">
          <Button
            variant="outline"
            size="sm"
            className="h-8 px-2 sm:px-3"
            disabled={isBusy}
            onClick={mayBeLive ? onCheck : onRetry}
            aria-label={`${mayBeLive ? 'Check' : 'Retry'} ${title}`}
          >
            {mayBeLive ? <SearchCheck className="h-4 w-4" /> : <RotateCcw className="h-4 w-4" />}
            <span className="hidden sm:inline">{mayBeLive ? 'Check' : 'Retry'}</span>
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="h-8 w-8 p-0"
                disabled={isBusy}
                aria-label={`More actions for ${title}`}
              >
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {!mayBeLive && (
                <>
                  <DropdownMenuItem onSelect={onSchedule}>
                    <CalendarClock className="h-4 w-4 mr-2" />
                    Schedule
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={onReturnToDraft}>
                    <Undo2 className="h-4 w-4 mr-2" />
                    Back to draft
                  </DropdownMenuItem>
                </>
              )}
              <DropdownMenuItem onSelect={onDelete}>
                <Trash2 className="h-4 w-4 mr-2" />
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </TableCell>
    </TableRow>
  );
}
