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
import { parseTime } from './time-entry';

interface TimeFieldProps {
  label: string;
  /** "HH:mm". Null while what is typed is no time. */
  value: string | null;
  onChange(value: string | null): void;
  className?: string;
}

/** A time of the day, typed. The exact minute is kept. */
export function TimeField({ label, value, onChange, className }: TimeFieldProps) {
  const [text, setText] = useState(value ?? '');
  // Changed from outside. What is being typed stays as it is.
  useEffect(() => {
    if (value !== null) setText((typed) => (parseTime(typed) === value ? typed : value));
  }, [value]);
  const tidy = () => setText((typed) => parseTime(typed) ?? typed);
  return (
    <Input
      aria-label={label}
      aria-invalid={value === null}
      inputMode="numeric"
      autoComplete="off"
      maxLength={8}
      value={text}
      onFocus={(event) => event.target.select()}
      onChange={(event) => {
        setText(event.target.value);
        onChange(parseTime(event.target.value));
      }}
      onBlur={tidy}
      onKeyDown={(event) => event.key === 'Enter' && tidy()}
      className={cn(
        'w-[4.5rem] text-center tabular-nums',
        value === null && 'border-destructive',
        className
      )}
    />
  );
}
