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

import { useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ArrowUpDown, Plus, X } from 'lucide-react';
import {
  MAX_DAYS_AHEAD,
  type BatchResult,
  type PostRow,
  type RefusedPost,
  type Weekday,
} from '@isekai/shared/api';
import { dayAndTime } from '@isekai/shared/post-text';
import { spreadDay, spreadPosts } from '@isekai/shared/spread';
import { DayField } from '@/components/shared/DayField';
import { RefusedList } from '@/components/shared/RefusedList';
import { TimeField } from '@/components/shared/TimeField';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { useIsWide } from '@/hooks/use-mobile';
import { useNow } from '@/hooks/useNow';
import { usePostActions } from '@/hooks/usePostActions';
import { storageKey } from '@/lib/account-address';
import { posts as postsApi } from '@/lib/api/posts';
import { postKeys } from '@/lib/query-keys';
import { fromInputValues, serverTimeZone, serverZoneName, toInputValues } from '@/lib/timezone';
import { cn } from '@/lib/utils';
import { useAccount } from '@/stores/session';

interface ScheduleWindowProps {
  /** 1 to MAX_TO_SCHEDULE, in the order in which they go out */
  posts: PostRow[];
  mode: 'schedule' | 'change';
  onClose(): void;
  /** The answer, for the selection of the page */
  onDone?(result: BatchResult): void;
}
/** The most posts the window takes */
export const MAX_TO_SCHEDULE = 500;

const DAY_MS = 24 * 60 * 60_000;
const MAX_A_DAY = 24;
const WEEK: { day: Weekday; short: string; name: string }[] = [
  { day: 'monday', short: 'Mo', name: 'Monday' },
  { day: 'tuesday', short: 'Tu', name: 'Tuesday' },
  { day: 'wednesday', short: 'We', name: 'Wednesday' },
  { day: 'thursday', short: 'Th', name: 'Thursday' },
  { day: 'friday', short: 'Fr', name: 'Friday' },
  { day: 'saturday', short: 'Sa', name: 'Saturday' },
  { day: 'sunday', short: 'Su', name: 'Sunday' },
];

/** What was chosen last time by this account */
interface LastChoice {
  way: 'all' | 'spread';
  time: string | null;
  times: string[];
  days: Weekday[];
}

function readChoice(key: string): LastChoice {
  const usual: LastChoice = {
    way: 'spread',
    time: null,
    times: spreadDay(3).map(({ time }) => time),
    days: [],
  };
  try {
    return { ...usual, ...JSON.parse(localStorage.getItem(key) ?? '{}') };
  } catch {
    return usual;
  }
}

const minuteOf = (time: Date | string) => Math.floor(new Date(time).getTime() / 60_000);
const nextMinute = (now: Date) => new Date((minuteOf(now) + 1) * 60_000);

/** The next time the clock on the server shows that, or in an hour. */
function firstMoment(time: string | null, now: Date): { date: string; time: string } {
  if (!time) {
    const fiveMinutes = 5 * 60_000;
    const inAnHour = Math.ceil((now.getTime() + 60 * 60_000) / fiveMinutes) * fiveMinutes;
    return toInputValues(new Date(inAnHour));
  }
  const today = toInputValues(now).date;
  return fromInputValues(today, time) > now
    ? { date: today, time }
    : { date: toInputValues(new Date(now.getTime() + DAY_MS)).date, time };
}

/** When 1 to 500 posts go out. Nothing is sent before the button. */
export function ScheduleWindow({ posts: listed, mode, onClose, onDone }: ScheduleWindowProps) {
  const [isTurned, setTurned] = useState(false);
  const posts = useMemo(() => (isTurned ? [...listed].reverse() : listed), [listed, isTurned]);
  const isWide = useIsWide();
  const { id: accountId, username } = useAccount();
  const actions = usePostActions();
  const now = useNow();
  const timeZone = serverTimeZone();
  const key = storageKey(accountId, 'schedule');
  const isOne = posts.length === 1;

  const [last] = useState(() => readChoice(key));
  const [way, setWay] = useState<LastChoice['way']>(isOne ? 'all' : last.way);
  const [moment, setMoment] = useState<{ date: string; time: string | null }>(() => {
    const { goesOutAt } = posts[0];
    return mode === 'change' && isOne && goesOutAt
      ? toInputValues(new Date(goesOutAt))
      : firstMoment(last.time, now);
  });
  const [times, setTimes] = useState<(string | null)[]>(last.times);
  const [days, setDays] = useState<Weekday[]>(last.days);
  const [from, setFrom] = useState(() => toInputValues(new Date(now.getTime() + DAY_MS)).date);
  const [chosenUse, setUse] = useState<'skip' | 'use' | null>(null);
  const [done, setDone] = useState<{ count: number; refused: RefusedPost[] } | null>(null);

  const number = isOne ? '1 post' : `${posts.length} posts`;
  const soonest = nextMinute(now).getTime();
  const own = useMemo(
    () => new Set(posts.flatMap(({ goesOutAt }) => (goesOutAt ? [minuteOf(goesOutAt)] : []))),
    [posts]
  );

  const isSpread = way === 'spread';
  const clocks = times.filter((time) => time !== null);
  const plain = useMemo(() => {
    const start = new Date(Math.max(fromInputValues(from, '00:00').getTime(), soonest));
    return isSpread ? spreadPosts(posts.length, clocks, days, start, [], timeZone) : [];
  }, [isSpread, from, clocks.join(), days, soonest, posts.length, timeZone]);
  const at = moment.time ? fromInputValues(moment.date, moment.time) : null;

  // The posts that have a time already, until long after the last one
  const start = fromInputValues(isSpread ? from : moment.date, '00:00').toISOString();
  const end = new Date((plain.at(-1) ?? new Date(start)).getTime() + (isSpread ? 31 : 1) * DAY_MS);
  const until = fromInputValues(toInputValues(end).date, '00:00').toISOString();
  const taken = useQuery({
    queryKey: postKeys.times(start, until),
    queryFn: () => postsApi.times(start, until),
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });
  const takenTimes = (taken.data?.times ?? []).filter((time) => !own.has(minuteOf(time)));
  const takenMinutes = new Set(takenTimes.map(minuteOf));
  const conflicts = plain.filter((time) => takenMinutes.has(minuteOf(time))).length;
  const skipping =
    conflicts > 0
      ? spreadPosts(
          posts.length,
          clocks,
          days,
          new Date(Math.max(Date.parse(start), soonest)),
          takenTimes.map((time) => new Date(time)),
          timeZone
        )
      : plain;
  // If an automation has the same times every day, skipping would move everything by weeks
  const delay = conflicts > 0 ? skipping.at(-1)!.getTime() - plain.at(-1)!.getTime() : 0;
  const use = chosenUse ?? (delay > 7 * DAY_MS ? 'use' : 'skip');
  const spread = use === 'skip' ? skipping : plain;
  const result = isSpread ? spread : at ? posts.map(() => at) : [];

  const problem = isSpread
    ? times.length === 0
      ? 'Add a time.'
      : clocks.length < times.length
        ? 'Enter each time like 19:30.'
        : null
    : !at
      ? 'Enter the time like 19:30.'
      : at <= now
        ? mode === 'change'
          ? 'This time has passed. Choose a later one.'
          : 'This time has passed. Choose a later one, or use Publish now.'
        : null;
  const isTooLate =
    result.length > 0 && result.at(-1)!.getTime() > now.getTime() + MAX_DAYS_AHEAD * DAY_MS;
  const shownProblem =
    problem ?? (isTooLate ? 'The last one is more than a year ahead. Use more times a day.' : null);
  const text = (date: Date) => dayAndTime(date, timeZone, now);

  const save = async () => {
    const choice: LastChoice = {
      way: isOne ? last.way : way,
      time: isSpread ? last.time : moment.time,
      times: clocks,
      days,
    };
    localStorage.setItem(key, JSON.stringify(choice));
    const items = posts.map(({ id }, index) => ({ id, at: result[index].toISOString() }));
    const answer = await actions.schedule(items);
    onDone?.(answer);
    if (answer.refused.length === 0) onClose();
    else setDone({ count: answer.posts.length, refused: answer.refused });
  };

  const moments = (
    <span className="flex flex-wrap items-center gap-2">
      <DayField
        label="Day"
        value={moment.date}
        onChange={(date) => setMoment({ ...moment, date })}
      />
      <TimeField
        label="Time"
        value={moment.time}
        onChange={(time) => setMoment({ ...moment, time })}
      />
    </span>
  );

  return (
    <Dialog open onOpenChange={(open) => !open && !actions.isBusy && onClose()}>
      <DialogContent
        className="max-h-[100dvh] gap-5 overflow-y-auto sm:max-w-xl"
        // Into the time, as that is what is changed. Not on a phone, where the keyboard would
        // cover half of the window.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const window = event.target as HTMLElement | null;
          const time = isWide && isOne ? window?.querySelector('input') : null;
          (time ?? window)?.focus();
        }}
      >
        <DialogHeader className="text-left">
          <DialogTitle className="pr-6 [overflow-wrap:anywhere]">
            {mode === 'change' ? 'Change the time of' : 'Schedule'}{' '}
            {isOne ? posts[0].title : number} for {username}
          </DialogTitle>
          <DialogDescription>
            Times in {serverZoneName()}, the time of the server.
          </DialogDescription>
        </DialogHeader>

        {done ? (
          <>
            {done.count > 0 && <p className="text-sm">{done.count} of them have their time now.</p>}
            <RefusedList refused={done.refused} onClose={onClose} />
            <DialogFooter>
              <Button onClick={onClose}>Close</Button>
            </DialogFooter>
          </>
        ) : (
          <form
            className="space-y-5"
            onSubmit={(event) => {
              event.preventDefault();
              if (!shownProblem && !actions.isBusy) void save();
            }}
          >
            {isOne ? (
              moments
            ) : (
              <RadioGroup
                aria-label="When they go out"
                value={way}
                onValueChange={(value) => setWay(value as LastChoice['way'])}
                className="gap-5"
              >
                <div className="space-y-2">
                  <Choice value="all" label="All at the same time" />
                  {!isSpread && <div className="pl-7">{moments}</div>}
                </div>
                <div className="space-y-3">
                  <Choice value="spread" label="Spread out" />
                  {isSpread && (
                    <div className="space-y-4 pl-7">
                      <SpreadTimes times={times} onChange={setTimes} />
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span>From</span>
                        <DayField label="From" value={from} onChange={setFrom} />
                        <span className="hidden sm:inline">on</span>
                        <Days days={days} onChange={setDays} />
                      </div>
                    </div>
                  )}
                </div>
              </RadioGroup>
            )}

            {shownProblem ? (
              <p role="alert" className="text-sm">
                {shownProblem}
              </p>
            ) : (
              isSpread && (
                <div className="space-y-3 rounded-lg border p-4 text-sm">
                  <p className="tabular-nums [overflow-wrap:anywhere]">
                    First: <strong>{text(result[0])}</strong>, {posts[0].title}
                    <br />
                    Last: <strong>{text(result.at(-1)!)}</strong>, {posts.at(-1)!.title}
                  </p>
                  {conflicts > 0 && (
                    <RadioGroup
                      aria-label="Times that are taken"
                      value={use}
                      onValueChange={(value) => setUse(value as 'skip' | 'use')}
                    >
                      <p>
                        {conflicts === 1
                          ? '1 of these times already has a post.'
                          : `${conflicts} of these times already have a post.`}
                      </p>
                      <Choice value="skip" label={`Skip them, last ${text(skipping.at(-1)!)}`} />
                      <Choice value="use" label={`Use them anyway, last ${text(plain.at(-1)!)}`} />
                    </RadioGroup>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setTurned(!isTurned)}
                  >
                    <ArrowUpDown />
                    Turn the order around
                  </Button>
                </div>
              )
            )}
            {!shownProblem && !isSpread && at && takenMinutes.has(minuteOf(at)) && (
              <p className="text-sm text-muted-foreground">
                Another post goes out at this time. Both will go out.
              </p>
            )}
            {taken.isError && (
              <p className="text-sm text-muted-foreground">
                It could not be checked which times are taken.
              </p>
            )}
            {actions.progress && (
              <p role="status" className="text-sm tabular-nums">
                {actions.progress.done} of {actions.progress.total} scheduled
              </p>
            )}

            <DialogFooter className="gap-2 sm:space-x-0">
              <Button type="button" variant="outline" disabled={actions.isBusy} onClick={onClose}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={actions.isBusy || shownProblem !== null || (isSpread && taken.isPending)}
              >
                {mode === 'change' ? 'Change time' : `Schedule ${number}`}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Choice({ value, label }: { value: string; label: string }) {
  return (
    <Label className="flex min-h-6 cursor-pointer items-center gap-3 font-normal">
      <RadioGroupItem value={value} />
      {label}
    </Label>
  );
}

function SpreadTimes({
  times,
  onChange,
}: {
  times: (string | null)[];
  onChange(times: (string | null)[]): void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const setCount = (text: string) => {
    setTyped(text);
    const count = Number(text);
    if (Number.isInteger(count) && count >= 1 && count <= MAX_A_DAY) {
      onChange(spreadDay(count).map(({ time }) => time));
    }
  };
  /** In the largest gap of the day, so that adding never makes two at once */
  const add = () => {
    const minutes = times
      .filter((time) => time !== null)
      .map((time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3)))
      .sort((a, b) => a - b);
    const edges = [8 * 60, ...minutes, 23 * 60];
    let best = { start: 8 * 60, length: 0 };
    for (let index = 1; index < edges.length; index++) {
      const length = edges[index] - edges[index - 1];
      if (length > best.length) best = { start: edges[index - 1], length };
    }
    const middle = Math.round((best.start + best.length / 2) / 5) * 5;
    const pad = (value: number) => String(value).padStart(2, '0');
    onChange([...times, `${pad(Math.floor(middle / 60))}:${pad(middle % 60)}`]);
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <Input
        aria-label="Posts a day"
        inputMode="numeric"
        maxLength={2}
        value={typed ?? times.length}
        onFocus={(event) => event.target.select()}
        onChange={(event) => setCount(event.target.value)}
        onBlur={() => setTyped(null)}
        className="w-14 text-center tabular-nums"
      />
      <span>a day at</span>
      {times.map((time, index) => (
        <span key={index} className="relative">
          <TimeField
            label={`Time ${index + 1}`}
            value={time}
            onChange={(value) =>
              onChange(times.map((other, place) => (place === index ? value : other)))
            }
            className="w-[6.25rem] pl-2 pr-9 text-left"
          />
          <button
            type="button"
            aria-label={`Remove ${time ?? 'this time'}`}
            onClick={() => onChange(times.filter((_, place) => place !== index))}
            className="absolute inset-y-0 right-0 flex w-9 items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </span>
      ))}
      {times.length < MAX_A_DAY && (
        <Button type="button" variant="outline" size="icon" aria-label="Add a time" onClick={add}>
          <Plus />
        </Button>
      )}
    </div>
  );
}

/** Empty means every day. The last one cannot be taken away. */
function Days({ days, onChange }: { days: Weekday[]; onChange(days: Weekday[]): void }) {
  const isOn = (day: Weekday) => days.length === 0 || days.includes(day);
  const toggle = (day: Weekday) => {
    const next = WEEK.map((one) => one.day).filter((one) => (one === day ? !isOn(one) : isOn(one)));
    if (next.length > 0) onChange(next.length === WEEK.length ? [] : next);
  };
  return (
    <span role="group" aria-label="Days" className="flex flex-wrap gap-1">
      {WEEK.map(({ day, short, name }) => (
        <button
          key={day}
          type="button"
          aria-label={name}
          aria-pressed={isOn(day)}
          onClick={() => toggle(day)}
          className={cn(
            'h-11 w-9 rounded-md border text-sm sm:h-9',
            isOn(day)
              ? 'border-primary bg-secondary font-medium'
              : 'border-input text-muted-foreground line-through'
          )}
        >
          {short}
        </button>
      ))}
    </span>
  );
}
