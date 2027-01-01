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
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

interface NumberFieldProps {
  label: string;
  /** Null: empty */
  value: number | null;
  min?: number;
  max: number;
  onChange(value: number): void;
  invalid?: boolean;
  className?: string;
}

/** A whole number. It is limited when the field is left, not while somebody types (FL6). */
export function NumberField({
  label,
  value,
  min = 1,
  max,
  onChange,
  invalid,
  className,
}: NumberFieldProps) {
  const [text, setText] = useState(String(value ?? ''));
  useEffect(() => setText(String(value ?? '')), [value]);

  const leave = () => {
    const typed = Math.round(Number(text));
    // Older versions allowed more: what is not changed stays
    if (!text.trim() || !Number.isFinite(typed) || typed === value) {
      return setText(String(value ?? ''));
    }
    const limited = Math.min(max, Math.max(min, typed));
    setText(String(limited));
    if (limited !== value) onChange(limited);
  };

  return (
    <Input
      inputMode="numeric"
      aria-label={label}
      aria-invalid={invalid || undefined}
      value={text}
      onFocus={(event) => event.target.select()}
      onChange={(event) => setText(event.target.value.replace(/[^\d]/g, ''))}
      onBlur={leave}
      onKeyDown={(event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        leave();
      }}
      className={cn(
        'h-11 w-16 text-center tabular-nums text-foreground aria-[invalid=true]:border-destructive sm:h-9',
        className
      )}
    />
  );
}
