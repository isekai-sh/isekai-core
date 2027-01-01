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
import { CalendarDays } from 'lucide-react';
import { MAX_DAYS_AHEAD } from '@isekai/shared/api';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { toInputValues } from '@/lib/timezone';

// The calendar knows only the browser's zone, so a day goes in and out as plain numbers
const toCalendar = (day: string) => {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year, month - 1, date);
};
const fromCalendar = (date: Date) =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-');

/** "Sat 2 Jan 2027". Always with the year, and never as 01/02/2027. */
export const dayName = (day: string) =>
  toCalendar(day)
    .toLocaleDateString('en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    })
    .replace(',', '');

interface DayFieldProps {
  label: string;
  /** "2027-01-02", a day on the server */
  value: string;
  onChange(value: string): void;
}

/**
 * A day from today on, by its name. The field of the browser shows numbers, which can be read in
 * two ways. For all pages.
 */
export function DayField({ label, value, onChange }: DayFieldProps) {
  const [isOpen, setOpen] = useState(false);
  const today = toInputValues(new Date()).date;
  const last = toInputValues(new Date(Date.now() + MAX_DAYS_AHEAD * 24 * 60 * 60_000)).date;
  const text = dayName(value);
  return (
    <Popover open={isOpen} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" aria-label={`${label}: ${text}`}>
          <CalendarDays aria-hidden="true" />
          {text}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <Calendar
          mode="single"
          autoFocus
          weekStartsOn={1}
          today={toCalendar(today)}
          defaultMonth={toCalendar(value)}
          startMonth={toCalendar(today)}
          endMonth={toCalendar(last)}
          disabled={{ before: toCalendar(today), after: toCalendar(last) }}
          selected={toCalendar(value)}
          onSelect={(date) => {
            if (date) onChange(fromCalendar(date));
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
