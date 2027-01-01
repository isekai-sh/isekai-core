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
import { isPrice } from '@/lib/money';

interface PriceFieldProps {
  /** Null while it is empty or not a price */
  cents: number | null;
  onChange(cents: number | null): void;
  /** What it is called, if there are several */
  label?: string;
  placeholder?: string;
}

const toText = (cents: number | null) => (cents === null ? '' : (cents / 100).toFixed(2));
const toCents = (text: string) =>
  /^\d+([.,]\d{1,2})?$/.test(text.trim())
    ? Math.round(Number(text.trim().replace(',', '.')) * 100)
    : null;

/** A price in dollars. What is typed stays as typed until the field is left. */
export function PriceField({
  cents,
  onChange,
  label = 'Price',
  placeholder = '25.00',
}: PriceFieldProps) {
  const [text, setText] = useState(toText(cents));
  const [isLeft, setLeft] = useState(false);
  // A saved price was chosen. What is being typed stays as it is.
  useEffect(() => {
    setText((typed) => (toCents(typed) === cents ? typed : toText(cents)));
  }, [cents]);
  const isWrong = isLeft && text.trim() !== '' && !isPrice(toCents(text));

  return (
    <span className="block">
      <span className="relative block">
        <span aria-hidden="true" className="absolute left-3 top-2 text-sm text-muted-foreground">
          $
        </span>
        <Input
          inputMode="decimal"
          aria-label={label}
          aria-invalid={isWrong}
          placeholder={placeholder}
          className="pl-7 tabular-nums"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            onChange(toCents(event.target.value));
          }}
          onFocus={() => setLeft(false)}
          onBlur={() => {
            setLeft(true);
            const typed = toCents(text);
            if (typed !== null) setText(toText(typed));
          }}
        />
      </span>
      {isWrong && (
        <span className="mt-1 block text-xs text-destructive">
          Enter a price from $1 to $10,000.
        </span>
      )}
    </span>
  );
}
