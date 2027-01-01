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

interface PriceFieldProps {
  /** Null while it is empty or not a price */
  cents: number | null;
  onChange(cents: number | null): void;
}

const toText = (cents: number | null) => (cents === null ? '' : (cents / 100).toFixed(2));
const toCents = (text: string) =>
  /^\d+([.,]\d{1,2})?$/.test(text.trim())
    ? Math.round(Number(text.trim().replace(',', '.')) * 100)
    : null;

export function PriceField({ cents, onChange }: PriceFieldProps) {
  const [text, setText] = useState(toText(cents));
  // A saved price was chosen. What is being typed stays as it is.
  useEffect(() => {
    setText((typed) => (toCents(typed) === cents ? typed : toText(cents)));
  }, [cents]);
  return (
    <Input
      inputMode="decimal"
      aria-label="Price"
      placeholder="25.00"
      value={text}
      onChange={(event) => {
        setText(event.target.value);
        onChange(toCents(event.target.value));
      }}
    />
  );
}
