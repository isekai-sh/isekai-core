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

import { useEffect, useId, useState } from 'react';
import { Input } from '@/components/ui/input';
import { parseClock } from '@/lib/timezone';
import { cn } from '@/lib/utils';

interface TimeFieldProps {
  label: string;
  /** "HH:mm". Null while what is typed is no time. */
  value: string | null;
  onChange(value: string | null): void;
  disabled?: boolean;
  className?: string;
}

/**
 * A time of the day, typed: 1930 or 19:30. The exact minute is kept. The field of the browser shows
 * AM and PM on some computers, and menus for hours and minutes take four clicks.
 */
export function TimeField({ label, value, onChange, disabled, className }: TimeFieldProps) {
  const [text, setText] = useState(value ?? '');
  const [isLeft, setLeft] = useState(false);
  const errorId = useId();
  // Changed from outside. What is being typed stays as it is.
  useEffect(() => {
    if (value !== null) setText((typed) => (parseClock(typed) === value ? typed : value));
  }, [value]);
  const isWrong = isLeft && value === null;
  /** "1930" becomes "19:30". What is no time stays, to be corrected. */
  const tidy = () => {
    setText((typed) => parseClock(typed) ?? typed);
    setLeft(true);
  };

  return (
    <span className="inline-block">
      <Input
        aria-label={label}
        aria-invalid={isWrong}
        aria-describedby={isWrong ? errorId : undefined}
        disabled={disabled}
        inputMode="numeric"
        autoComplete="off"
        placeholder="19:30"
        maxLength={8}
        value={text}
        // Typing replaces the time. A click would otherwise put the cursor into it.
        onFocus={(event) => event.currentTarget.select()}
        onClick={(event) => event.currentTarget.select()}
        onChange={(event) => {
          setLeft(false);
          setText(event.target.value);
          onChange(parseClock(event.target.value));
        }}
        onBlur={tidy}
        onKeyDown={(event) => event.key === 'Enter' && tidy()}
        className={cn(
          'w-[4.5rem] px-2 text-center tabular-nums',
          isWrong && 'border-danger',
          className
        )}
      />
      {isWrong && (
        <span id={errorId} role="alert" className="mt-1 block text-second text-danger">
          Like 19:30
        </span>
      )}
    </span>
  );
}
