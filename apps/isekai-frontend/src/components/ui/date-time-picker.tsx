import * as React from 'react';
import { CalendarIcon } from 'lucide-react';

import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Label } from '@/components/ui/label';
import { formatServerDate, fromServerClock, serverZoneName, toServerClock } from '@/lib/timezone';

/** Takes and returns points in time. What it shows and lets pick is server time. */
interface DateTimePickerProps {
  date?: Date;
  setDate: (date: Date | undefined) => void;
  label?: string;
  minDate?: Date;
}

const QUARTER = 15 * 60 * 1000;
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const MINUTES = [0, 15, 30, 45];
const twoDigits = (value: number) => String(value).padStart(2, '0');

/** The first quarter of an hour that can still be scheduled: posts need an hour of notice. */
const earliestTime = () => new Date(Math.ceil((Date.now() + 4 * QUARTER) / QUARTER) * QUARTER);

/** The server's day as the calendar needs it, which only looks at the browser's day. */
function toCalendarDay(date: Date): Date {
  const { year, month, day } = toServerClock(date);
  return new Date(year, month - 1, day);
}

export function DateTimePicker({
  date,
  setDate,
  label = 'Pick a date and time',
  minDate,
}: DateTimePickerProps) {
  const clock = date && toServerClock(date);
  const [hour, setHour] = React.useState(clock?.hour ?? 12);
  const [minute, setMinute] = React.useState(clock ? Math.floor(clock.minute / 15) * 15 : 0);

  // Sync hour and minute when date prop changes
  React.useEffect(() => {
    if (!date) return;
    const shown = toServerClock(date);
    setHour(shown.hour);
    setMinute(Math.floor(shown.minute / 15) * 15);
  }, [date]);

  const earliest = earliestTime();
  const firstDay = toCalendarDay(minDate ?? new Date());

  /** The chosen day with another time on it, or undefined if that is too early. */
  const at = (newHour: number, newMinute: number): Date | undefined => {
    if (!clock) return undefined;
    const time = fromServerClock({ ...clock, hour: newHour, minute: newMinute });
    return time < earliest ? undefined : time;
  };

  const handleDateSelect = (selectedDay: Date | undefined) => {
    if (!selectedDay) {
      setDate(undefined);
      return;
    }
    // Keep the time, unless it is too early on the new day
    const time = fromServerClock({
      year: selectedDay.getFullYear(),
      month: selectedDay.getMonth() + 1,
      day: selectedDay.getDate(),
      hour,
      minute,
    });
    setDate(time < earliest ? earliest : time);
  };

  const handleHourChange = (value: string) => {
    const newHour = Number(value);
    const minutes = [minute, ...MINUTES.filter((option) => option > minute)];
    setDate(minutes.map((option) => at(newHour, option)).find(Boolean) ?? earliest);
  };

  const handleMinuteChange = (value: string) => setDate(at(hour, Number(value)) ?? earliest);

  return (
    <div className={label ? 'space-y-2' : ''}>
      {label && <Label>{label}</Label>}
      <div className="flex gap-2 items-center">
        <Popover>
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              className={cn(
                'h-8 justify-start text-left font-normal',
                !date && 'text-muted-foreground'
              )}
            >
              <CalendarIcon className="mr-2 h-4 w-4" />
              {date ? formatServerDate(date) : <span>Pick date</span>}
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-auto p-0" align="start">
            <Calendar
              mode="single"
              selected={date && toCalendarDay(date)}
              defaultMonth={toCalendarDay(date ?? new Date())}
              today={toCalendarDay(new Date())}
              onSelect={handleDateSelect}
              disabled={(day) => day < firstDay}
              initialFocus
            />
            <p className="max-w-64 px-3 pb-3 text-xs text-muted-foreground">
              Times are in server time ({serverZoneName()}). Each post goes out up to 5 minutes
              after the time you choose.
            </p>
          </PopoverContent>
        </Popover>
        <Select value={String(hour)} onValueChange={handleHourChange} disabled={!date}>
          <SelectTrigger className="w-16 h-8">
            <SelectValue placeholder="Hour" />
          </SelectTrigger>
          <SelectContent>
            {HOURS.filter((option) => option === hour || at(option, 45)).map((option) => (
              <SelectItem key={option} value={String(option)}>
                {twoDigits(option)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="text-muted-foreground text-sm">:</span>
        <Select value={String(minute)} onValueChange={handleMinuteChange} disabled={!date}>
          <SelectTrigger className="w-16 h-8">
            <SelectValue placeholder="Min" />
          </SelectTrigger>
          <SelectContent>
            {MINUTES.filter((option) => option === minute || at(hour, option)).map((option) => (
              <SelectItem key={option} value={String(option)}>
                {twoDigits(option)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="text-xs text-muted-foreground">{serverZoneName()}</span>
      </div>
    </div>
  );
}
