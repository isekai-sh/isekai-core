import { useEffect, useId, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { ScheduleLine, Weekday } from '@isekai/shared/api';
import { MAX_LINES, MAX_POSTS, MAX_TIMES, WEEK } from '@isekai/shared/automation-text';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { serverZoneName } from '@/lib/timezone';
import { cn } from '@/lib/utils';
import { Choice, Problem } from './Choice';
import { NumberField } from './NumberField';
import { isSame, perDayOf, readTime, spreadLines, WEEKLY } from './settings';

interface ScheduleFieldsProps {
  value: ScheduleLine[];
  onChange(value: ScheduleLine[]): void;
  /** By path, such as "schedule.0.times.1" */
  problems: Record<string, string>;
}

const QUICK = [
  ...[1, 3, 5].map((perDay) => ({ label: `${perDay} a day`, lines: spreadLines(perDay) })),
  { label: 'Once a week', lines: WEEKLY },
];

/** When it posts and how many: one sentence for each line. */
export function ScheduleFields({ value, onChange, problems }: ScheduleFieldsProps) {
  const change = (index: number, line: ScheduleLine) =>
    onChange(value.map((other, place) => (place === index ? line : other)));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {QUICK.map(({ label, lines }) => (
          <Button
            key={label}
            type="button"
            variant="outline"
            aria-pressed={isSame(lines, value)}
            onClick={() => onChange(lines)}
            className={cn('h-11 sm:h-9', isSame(lines, value) && 'border-primary bg-secondary')}
          >
            {label}
          </Button>
        ))}
        <span className="flex items-center gap-2 text-sm text-muted-foreground">
          or
          <NumberField
            label="Posts a day"
            value={perDayOf(value)}
            max={MAX_POSTS}
            onChange={(perDay) => onChange(spreadLines(perDay))}
          />
          a day
        </span>
      </div>

      {value.map((line, index) => (
        <LineFields
          key={index}
          line={line}
          onChange={(changed) => change(index, changed)}
          onRemove={
            value.length > 1
              ? () => onChange(value.filter((_, place) => place !== index))
              : undefined
          }
          problem={(field) => problems[`schedule.${index}${field}`]}
        />
      ))}
      <Problem>{problems.schedule}</Problem>
      {value.length === 0 && (
        <Button type="button" variant="outline" onClick={() => onChange(spreadLines(1))}>
          Add a time
        </Button>
      )}
    </div>
  );
}

/** For posts at other times with another number or on other days. */
export function AddLineButton({
  value,
  onChange,
}: Pick<ScheduleFieldsProps, 'value' | 'onChange'>) {
  if (value.length === 0 || value.length >= MAX_LINES) return null;
  return (
    <Button
      type="button"
      variant="outline"
      onClick={() => onChange([...value, { posts: 1, times: ['18:00'], days: ['saturday'] }])}
    >
      <Plus /> Other times on other days
    </Button>
  );
}

interface LineFieldsProps {
  line: ScheduleLine;
  onChange(line: ScheduleLine): void;
  onRemove?(): void;
  /** By the rest of the path, such as ".times.1" */
  problem(field: string): string | undefined;
}

function LineFields({ line, onChange, onRemove, problem }: LineFieldsProps) {
  const { posts, times, everyMinutes, days } = line;
  const [hasNewTime, setNewTime] = useState(false);
  const timesProblem =
    problem('.times') ?? times?.map((_, index) => problem(`.times.${index}`)).find(Boolean);

  return (
    <fieldset className="space-y-2">
      <legend className="sr-only">Times</legend>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span>Post</span>
        <NumberField
          label="Images each time"
          value={posts}
          max={MAX_POSTS}
          onChange={(number) => onChange({ ...line, posts: number })}
          invalid={Boolean(problem('.posts'))}
        />
        <span>{posts === 1 ? 'image' : 'images'}</span>
        <Choice
          label="How often"
          value={times ? 'times' : 'interval'}
          onChange={(kind) =>
            onChange(
              kind === 'times'
                ? { posts, times: ['18:00'], days }
                : { posts, everyMinutes: 120, days }
            )
          }
          options={[
            { value: 'times', label: 'at' },
            { value: 'interval', label: 'every' },
          ]}
        />
        {times?.map((time, index) => (
          <TimeField
            key={index}
            value={time}
            isNew={hasNewTime && index === times.length - 1}
            invalid={Boolean(problem(`.times.${index}`))}
            onChange={(changed) =>
              onChange({
                ...line,
                times: times.map((other, place) => (place === index ? changed : other)),
              })
            }
            onRemove={
              times.length > 1
                ? () => onChange({ ...line, times: times.filter((_, place) => place !== index) })
                : undefined
            }
          />
        ))}
        {times && times.length < MAX_TIMES && (
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="Add a time"
            className="h-11 w-11 sm:h-9 sm:w-9"
            onClick={() => {
              setNewTime(true);
              onChange({ ...line, times: [...times, ''] });
            }}
          >
            <Plus />
          </Button>
        )}
        {everyMinutes !== undefined && (
          <IntervalField
            minutes={everyMinutes}
            onChange={(minutes) => onChange({ ...line, everyMinutes: minutes })}
          />
        )}
        {times && <span className="text-muted-foreground">{serverZoneName()}</span>}
        <DaysField value={days} onChange={(changed) => onChange({ ...line, days: changed })} />
        {onRemove && (
          <Button type="button" variant="ghost" onClick={onRemove} className="h-11 sm:h-9">
            Remove
          </Button>
        )}
      </div>
      <Problem>
        {problem('.posts') ?? timesProblem ?? problem('.everyMinutes') ?? problem('')}
      </Problem>
    </fieldset>
  );
}

/** A time that is typed: 1930, 19:30 or 19. */
function TimeField({
  value,
  onChange,
  onRemove,
  isNew,
  invalid,
}: {
  value: string;
  onChange(value: string): void;
  onRemove?(): void;
  isNew: boolean;
  invalid: boolean;
}) {
  const [text, setText] = useState(value);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => setText(value), [value]);
  useEffect(() => {
    if (isNew) input.current?.focus();
  }, [isNew]);

  const leave = () => {
    if (!text.trim() && onRemove) return onRemove();
    const time = readTime(text);
    setText(time);
    if (time !== value) onChange(time);
  };
  return (
    <span className="relative inline-flex">
      <Input
        ref={input}
        inputMode="numeric"
        aria-label="Time"
        aria-invalid={invalid || undefined}
        placeholder="19:30"
        value={text}
        onFocus={(event) => event.target.select()}
        onChange={(event) => setText(event.target.value)}
        onBlur={leave}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          leave();
        }}
        className={cn(
          'h-11 w-24 tabular-nums aria-[invalid=true]:border-destructive sm:h-9',
          onRemove && 'pr-9'
        )}
      />
      {onRemove && (
        <button
          type="button"
          aria-label={`Remove ${value || 'this time'}`}
          // Before the field is left, which would add what was typed
          onPointerDown={(event) => event.preventDefault()}
          onClick={onRemove}
          className="absolute inset-y-0 right-0 flex w-9 items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      )}
    </span>
  );
}

const UNITS = { minutes: 1, hours: 60, days: 24 * 60 };
type Unit = keyof typeof UNITS;
const unitOf = (minutes: number): Unit =>
  minutes % UNITS.days === 0 ? 'days' : minutes % UNITS.hours === 0 ? 'hours' : 'minutes';

function IntervalField({
  minutes,
  onChange,
}: {
  minutes: number;
  onChange(minutes: number): void;
}) {
  const [unit, setUnit] = useState<Unit>(() => unitOf(minutes));
  const shown = minutes % UNITS[unit] === 0 ? unit : unitOf(minutes);
  const limits = { minutes: [15, 10_080], hours: [1, 168], days: [1, 7] }[shown];
  const number = minutes / UNITS[shown];
  return (
    <>
      <NumberField
        label="Every"
        value={number}
        min={limits[0]}
        max={limits[1]}
        onChange={(value) => onChange(value * UNITS[shown])}
      />
      <Choice
        label="Minutes, hours or days"
        value={shown}
        onChange={(next) => {
          setUnit(next);
          const value =
            next === 'minutes' ? Math.max(15, number) : Math.min(number, next === 'days' ? 7 : 168);
          onChange(value * UNITS[next]);
        }}
        options={(Object.keys(UNITS) as Unit[]).map((value) => ({ value, label: value }))}
      />
    </>
  );
}

const capital = (day: string) => day[0].toUpperCase() + day.slice(1);
const WORKDAYS = WEEK.slice(0, 5);
const WEEKEND = WEEK.slice(5);

/** One choice for the usual cases, and the seven days for the others. */
function DaysField({ value, onChange }: { value: Weekday[]; onChange(value: Weekday[]): void }) {
  const known: Record<string, Weekday[]> = {
    every: [],
    workdays: [...WORKDAYS],
    weekend: [...WEEKEND],
    ...Object.fromEntries(WEEK.map((day) => [day, [day]])),
  };
  const found = Object.keys(known).find((key) => isSame(known[key], value));
  const [isPicking, setPicking] = useState(!found);
  const name = useId();
  const shown = isPicking || !found ? 'several' : found;

  return (
    <>
      <span className="inline-flex max-w-full items-center gap-2">
        on
        <Choice
          label="Days"
          value={shown}
          onChange={(key) => {
            setPicking(key === 'several');
            if (key !== 'several') onChange(known[key]);
            else if (value.length === 0) onChange([...WEEK.slice(0, 1)]);
          }}
          options={[
            { value: 'every', label: 'every day' },
            { value: 'workdays', label: 'Monday to Friday' },
            { value: 'weekend', label: 'Saturday and Sunday' },
            ...WEEK.map((day) => ({ value: day as string, label: `every ${capital(day)}` })),
            { value: 'several', label: 'several days' },
          ]}
        />
      </span>
      {shown === 'several' && (
        <span role="group" aria-label="Several days" className="flex flex-wrap gap-1">
          {WEEK.map((day) => {
            const isChosen = value.includes(day);
            return (
              <label
                key={day}
                className={cn(
                  'flex h-11 w-11 cursor-pointer items-center justify-center rounded-md border border-input focus-within:ring-2 focus-within:ring-ring sm:h-9',
                  isChosen && 'border-primary bg-primary font-medium text-primary-foreground'
                )}
              >
                <input
                  type="checkbox"
                  name={name}
                  aria-label={capital(day)}
                  checked={isChosen}
                  onChange={() => {
                    const next = WEEK.filter((other) =>
                      other === day ? !isChosen : value.includes(other)
                    );
                    // No day at all would mean every day
                    if (next.length > 0) onChange(next);
                  }}
                  className="sr-only"
                />
                {capital(day).slice(0, 3)}
              </label>
            );
          })}
        </span>
      )}
    </>
  );
}
