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

import { AlertCircle, Loader2, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { errorText } from '@/lib/request';
import { cn } from '@/lib/utils';

interface ErrorStateProps {
  /** What is missing, for example "Posts could not be loaded". */
  title: string;
  error?: unknown;
  onRetry: () => unknown;
  isRetrying?: boolean;
  /** For a popover, a dialog or a row. */
  compact?: boolean;
  className?: string;
}

/**
 * Shown instead of a list or page that could not be loaded. Check for it before the empty state:
 * `isLoading ? spinner : !data ? <ErrorState ... /> : items.length === 0 ? empty : list`.
 */
export function ErrorState({
  title,
  error,
  onRetry,
  isRetrying = false,
  compact = false,
  className,
}: ErrorStateProps) {
  return (
    <div
      role="alert"
      className={cn(
        'flex flex-1 flex-col items-center justify-center text-center text-muted-foreground',
        compact ? 'gap-2 p-3' : 'gap-3 px-4 py-16',
        className
      )}
    >
      {!compact && <AlertCircle className="h-6 w-6 text-danger" aria-hidden="true" />}
      <div className="max-w-md [overflow-wrap:anywhere]">
        <p className={cn('font-medium text-foreground', compact ? 'text-sm' : 'mb-1 text-base')}>
          {title}
        </p>
        <p className={compact ? 'text-second' : 'text-sm'}>{errorText(error)}</p>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => void onRetry()}
        disabled={isRetrying}
      >
        {isRetrying ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <RotateCcw className="h-4 w-4" />
        )}
        Retry
      </Button>
    </div>
  );
}
