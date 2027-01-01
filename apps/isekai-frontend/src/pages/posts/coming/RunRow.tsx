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

import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { AutomationBlock, ComingRun } from '@isekai/shared/api';
import { useAddImages } from '@/components/add/add-images';
import { PostPicture } from '@/components/shared/PostPicture';
import { TimeText } from '@/components/shared/TimeText';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { postsOf } from './days';

const images = (count: number) => (count === 1 ? '1 image' : `${count} images`);
const ORDER = { oldest: 'oldest first', newest: 'newest first', random: null };

/** "1 random image", "3 images", "2 of 5 images" */
function amountText(run: ComingRun): string {
  const { wanted, available, takes } = run;
  if (run.blocked?.reason === 'no_images' || available < wanted) {
    return `${Math.min(wanted, available)} of ${images(wanted)}`;
  }
  if (takes !== 'random') return images(wanted);
  return wanted === 1 ? '1 random image' : `${wanted} random images`;
}

/** What an automation will do at one planned time. */
export function RunRow({
  run,
  timeForm = 'clock',
  hasRoom = false,
}: {
  run: ComingRun;
  timeForm?: 'clock' | 'day';
  /** The rows around it have checkboxes */
  hasRoom?: boolean;
}) {
  const [first, ...others] = run.likely;
  const isShort = !run.blocked && run.available < run.wanted;
  const amount = amountText(run);
  // One image has a name
  const title = run.wanted === 1 && first ? first.title : amount;
  return (
    <PlannedRow
      hasRoom={hasRoom}
      time={<TimeText at={run.at} form={timeForm} lateByUpTo={run.lateByUpTo} />}
      picture={first}
      title={title}
      isLikely={run.likely.length > 0}
      about={<AboutRun run={run} />}
      warning={run.blocked?.text ?? (isShort ? 'No more images left by then' : undefined)}
      pictures={others}
      action={run.blocked && <FixButton block={run.blocked} automationId={run.automation.id} />}
    />
  );
}

/** Many times of one automation on a day. */
export function RunGroupRow({
  runs,
  isOpen,
  onToggle,
  hasRoom = false,
}: {
  runs: ComingRun[];
  isOpen: boolean;
  onToggle(): void;
  hasRoom?: boolean;
}) {
  const last = runs[runs.length - 1];
  const total = runs.reduce((sum, run) => sum + postsOf(run), 0);
  const short = runs.filter((run) => postsOf(run) < run.wanted);
  const likely = runs.flatMap((run) => run.likely).slice(0, 6);
  // The same reason for all, such as a silent browser helper
  const reason = short.find(({ blocked }) => blocked)?.blocked;
  return (
    <PlannedRow
      hasRoom={hasRoom}
      time={
        <span className="whitespace-nowrap">
          <TimeText at={runs[0].at} form="clock" />-<TimeText at={last.at} form="clock" />
        </span>
      }
      picture={likely[0]}
      title={`${runs.length} times, ${
        runs[0].takes === 'random' && total !== 1 ? `${total} random images` : images(total)
      }`}
      isLikely={likely.length > 0}
      about={<AboutRun run={runs[0]} />}
      warning={
        short.length === 0
          ? undefined
          : reason && reason.reason !== 'no_images'
            ? reason.text
            : short.length === runs.length
              ? 'No images left by then'
              : `Not enough images for ${short.length} of them`
      }
      pictures={likely.slice(1)}
      action={
        <Button size="sm" variant="outline" aria-expanded={isOpen} onClick={onToggle}>
          {isOpen ? 'Hide times' : 'Show times'}
        </Button>
      }
    />
  );
}

/** "Evening set, oldest first, for subscribers of Tall" */
function AboutRun({ run }: { run: ComingRun }) {
  const { automation, audience, takes } = run;
  return (
    <>
      <Link
        to={`/automations/${automation.id}`}
        className="underline-offset-4 hover:text-foreground hover:underline"
      >
        {automation.name}
      </Link>
      {audience && `, for subscribers of ${audience.tiers.join(', ')}`}
      {ORDER[takes] && `, ${ORDER[takes]}`}
    </>
  );
}

/** Dashed, because it is not certain. It has the columns of PostRowView. */
function PlannedRow({
  time,
  picture,
  title,
  isLikely,
  about,
  warning,
  pictures,
  action,
  hasRoom,
}: {
  time: ReactNode;
  picture?: ComingRun['likely'][number];
  title: string;
  isLikely: boolean;
  about: ReactNode;
  warning?: string;
  pictures: ComingRun['likely'];
  action?: ReactNode;
  hasRoom: boolean;
}) {
  return (
    <div
      className={cn(
        'my-1 flex min-h-[72px] flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-dashed border-input/70 py-2 pl-3 pr-1',
        hasRoom && 'lg:pl-11'
      )}
    >
      <div className="grid min-w-0 flex-1 basis-60 grid-cols-[56px_minmax(0,1fr)] content-center gap-x-3 lg:grid-cols-[7rem_56px_minmax(0,1fr)]">
        <span className="col-start-2 row-start-1 lg:col-start-1 lg:row-span-2 lg:row-start-1 lg:self-center">
          {time}
        </span>
        {picture ? (
          <PostPicture
            post={picture}
            className="col-start-1 row-span-3 row-start-1 h-14 w-14 self-center rounded opacity-70 lg:col-start-2 lg:row-span-2 lg:row-start-1"
          />
        ) : (
          <span
            aria-hidden="true"
            className="col-start-1 row-span-3 row-start-1 flex h-14 w-14 items-center justify-center self-center rounded bg-secondary text-title text-muted-foreground lg:col-start-2 lg:row-span-2 lg:row-start-1"
          >
            {warning ? '–' : '?'}
          </span>
        )}
        <span className="col-start-2 row-start-2 flex min-w-0 items-baseline gap-2 self-end lg:col-start-3 lg:row-start-1">
          <span className="truncate font-medium">{title}</span>
          {isLikely && <span className="text-second text-info">likely</span>}
        </span>
        <span className="col-start-2 row-start-3 text-second text-muted-foreground [overflow-wrap:anywhere] lg:col-start-3 lg:row-start-2">
          {about}
          {warning && <span className="block text-warning">{warning}</span>}
        </span>
      </div>
      {pictures.length > 0 && (
        <div className="ml-[68px] flex gap-1 lg:ml-0">
          {pictures.map((likely, index) => (
            <PostPicture
              key={likely.id}
              post={likely}
              className={cn('h-10 w-10 rounded text-xs opacity-70', index > 1 && 'hidden sm:flex')}
            />
          ))}
        </div>
      )}
      {action && <div className="ml-[68px] pr-1 lg:ml-0">{action}</div>}
    </div>
  );
}

/** The way out of what keeps an automation from posting. The pause has its own on top. */
export function FixButton({
  block,
  automationId,
  variant = 'outline',
}: {
  block: AutomationBlock;
  automationId: string;
  variant?: 'outline' | 'default';
}) {
  const addImages = useAddImages((state) => state.open);
  if (block.fix === 'add_images') {
    return (
      <Button size="sm" variant={variant} onClick={() => addImages()}>
        Add images
      </Button>
    );
  }
  const link = {
    helper: { to: '/settings/connections', label: 'How to fix' },
    edit: { to: `/automations/${automationId}`, label: 'Change the times' },
    reconnect: { to: '/settings/accounts', label: 'Reconnect' },
    resume: null,
  }[block.fix];
  return (
    link && (
      <Button size="sm" variant={variant} asChild>
        <Link to={link.to}>{link.label}</Link>
      </Button>
    )
  );
}
