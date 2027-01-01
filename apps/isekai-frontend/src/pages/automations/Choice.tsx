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

import type { ReactNode, SelectHTMLAttributes } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

interface ChoiceProps<T extends string> extends Omit<
  SelectHTMLAttributes<HTMLSelectElement>,
  'value' | 'onChange'
> {
  label: string;
  value: T;
  onChange(value: T): void;
  options: { value: T; label: string }[];
}

/** One of a few, inside a sentence. The list of the system is the easiest one on a phone. */
export function Choice<T extends string>({
  label,
  value,
  onChange,
  options,
  className,
  ...props
}: ChoiceProps<T>) {
  return (
    <span className={cn('relative inline-flex max-w-full', className)}>
      <select
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value as T)}
        className="h-11 w-full min-w-0 appearance-none truncate rounded-md border border-input bg-background pl-3 pr-8 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 aria-[invalid=true]:border-destructive sm:h-9 md:text-sm"
        {...props}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <ChevronDown
        aria-hidden="true"
        className="pointer-events-none absolute right-2 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
      />
    </span>
  );
}

/** What is wrong with a field, next to it. */
export function Problem({ children }: { children?: ReactNode }) {
  return children ? (
    <p role="alert" className="w-full text-sm text-danger">
      {children}
    </p>
  ) : null;
}
