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
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Check, Plus } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { ComingItem, Home, HomePart, Lasts } from '@isekai/shared/api';
import { useAddImages } from '@/components/add/add-images';
import { ErrorState } from '@/components/ErrorState';
import { ListSkeleton } from '@/components/shared/ListSkeleton';
import { PageHeader } from '@/components/shared/PageHeader';
import { PostPicture } from '@/components/shared/PostPicture';
import { RefreshFailed } from '@/components/shared/RefreshFailed';
import { useSentence } from '@/components/shared/StateText';
import { distanceText, TimeText } from '@/components/shared/TimeText';
import { Button } from '@/components/ui/button';
import { useCounts } from '@/hooks/useCounts';
import { useNow } from '@/hooks/useNow';
import { usePostFromUrl } from '@/hooks/usePostFromUrl';
import { home } from '@/lib/api/home';
import { homeKeys } from '@/lib/query-keys';
import { ComingPostRow } from '@/pages/posts/coming/ComingPostRow';
import { PlanSomething } from '@/pages/posts/coming/ComingUpPage';
import { goingOut, postsOf, timeOf } from '@/pages/posts/coming/days';
import { RunRow } from '@/pages/posts/coming/RunRow';
import { addressInAccount } from '@/lib/account-address';
import { formatServerDate, fromInputValues } from '@/lib/timezone';
import { cn } from '@/lib/utils';
import { AccountPicture } from '@/components/frame/AccountPicture';
import { useAccount, useSessionStore } from '@/stores/session';
import { NeedsYouList } from './NeedsYouList';

type Posts = NonNullable<Home['wentOut']>['posts'];

/** "Am I fine, and what is next?" */
export default function HomePage() {
  const query = useQuery({
    queryKey: homeKeys.all,
    queryFn: home.get,
    staleTime: 0,
    refetchInterval: 30_000,
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <PageHeader title="Home" />
      {query.data ? (
        <>
          {query.isRefetchError && <RefreshFailed error={query.error} onRetry={query.refetch} />}
          {query.data.isNew ? (
            <FirstSteps />
          ) : (
            <Blocks data={query.data} isRetrying={query.isFetching} onRetry={query.refetch} />
          )}
        </>
      ) : query.error ? (
        <ErrorState title="Home could not be loaded" error={query.error} onRetry={query.refetch} />
      ) : (
        <ListSkeleton kind="rows" count={6} />
      )}
    </>
  );
}

function AddButton() {
  const open = useAddImages((state) => state.open);
  return (
    <Button onClick={() => open()}>
      <Plus />
      Add images
    </Button>
  );
}

/** For an account that never had a post */
function FirstSteps() {
  return (
    <div className="mx-auto mt-12 max-w-lg rounded-lg border bg-card p-6 text-center">
      <p className="text-base font-medium">
        Add images, approve the good ones, choose when they go out.
      </p>
      <p className="mt-2 text-muted-foreground">
        Nothing is published unless you or an automation you turned on says so.
      </p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        <AddButton />
        <Button variant="outline" asChild>
          <Link to="/settings/connections">Send them from ComfyUI</Link>
        </Button>
      </div>
    </div>
  );
}

function Block({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  const id = `home-${title.replace(/\W+/g, '-').toLowerCase()}`;
  return (
    <section aria-labelledby={id} className="mb-8">
      <div className="mb-2 flex min-h-9 items-center justify-between gap-4">
        <h2 id={id} className="text-base">
          {title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

const SeeAll = ({ to, of }: { to: string; of: string }) => (
  <Button variant="ghost" size="sm" asChild>
    <Link to={to} aria-label={`See all: ${of}`}>
      See all
    </Link>
  </Button>
);

function Blocks({
  data,
  isRetrying,
  onRetry,
}: {
  data: Home;
  isRetrying: boolean;
  onRetry(): unknown;
}) {
  const { needsReconnect } = useAccount();
  const { openPost } = usePostFromUrl();
  const { lasts, wentOut, week, missing } = data;
  const comingUp = data.comingUp && goingOut(data.comingUp);
  const isHeld = Boolean(useCounts().data?.paused) || data.comingUp?.length !== comingUp?.length;
  // The banner above asks for a connection, and the first number is what waits in Review
  const needs = data.needsYou.filter(({ type }) => type !== 'reconnect' && type !== 'review');

  const notLoaded = (part: HomePart, title: string) =>
    missing.includes(part) && (
      <div className="rounded-lg border">
        <ErrorState
          compact
          title={title}
          error={new Error('The rest of this page is current.')}
          onRetry={onRetry}
          isRetrying={isRetrying}
        />
      </div>
    );

  return (
    <>
      <Numbers week={week} lasts={lasts} comingUp={comingUp} />
      <Block title="Needs you">
        {needs.length > 0 && <NeedsYouList items={needs} />}
        {missing.includes('needsYou') ? (
          <div className={needs.length > 0 ? 'mt-2' : undefined}>
            {notLoaded(
              'needsYou',
              needs.length > 0 ? 'There may be more' : 'What needs you could not be loaded'
            )}
          </div>
        ) : (
          needs.length === 0 && (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-card px-4 py-3">
              {!needsReconnect && <Check aria-hidden="true" className="h-5 w-5 text-primary" />}
              <p className="mr-auto font-medium">
                {needsReconnect
                  ? 'Only the connection to DeviantArt, above.'
                  : 'Nothing needs you.'}
              </p>
              <AddButton />
            </div>
          )
        )}
      </Block>

      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_20rem] lg:gap-8">
        <Block
          title="Coming up"
          aside={comingUp && comingUp.length > 0 && <SeeAll to="/posts/coming" of="Coming up" />}
        >
          {notLoaded('comingUp', 'Coming up could not be loaded')}
          {comingUp?.length === 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-card px-4 py-3">
              <p className="mr-auto font-medium">
                {isHeld ? 'Nothing goes out while posting is paused.' : 'Nothing is planned.'}
              </p>
              {isHeld ? <SeeAll to="/posts/coming" of="Coming up" /> : <PlanSomething isQuiet />}
            </div>
          )}
          {comingUp?.map((item) =>
            item.type === 'post' ? (
              <ComingPostRow
                key={item.post.id}
                item={item}
                timeForm="day"
                onOpen={() => openPost(item.post.id)}
              />
            ) : (
              <RunRow key={`${item.automation.id}-${item.at}`} run={item} timeForm="day" />
            )
          )}
        </Block>

        <Block title="Last 7 days">
          {notLoaded('week', 'The last 7 days could not be loaded')}
          {week && <Week days={week} />}
        </Block>
      </div>

      <Block
        title={
          wentOut?.total
            ? `Went out in the last 24 hours: ${wentOut.total}`
            : 'Went out in the last 24 hours'
        }
        aside={wentOut && wentOut.total > 0 && <SeeAll to="/posts/published" of="Published" />}
      >
        {notLoaded('wentOut', 'What went out could not be loaded')}
        {wentOut?.total === 0 && <p className="text-muted-foreground">No post went out.</p>}
        {wentOut && wentOut.total > 0 && <WentOut posts={wentOut.posts} onOpen={openPost} />}
      </Block>

      <OtherAccounts />
    </>
  );
}

const number = (count: number) => count.toLocaleString('en-US');

/** The state of the account at a glance. Each number is the way to its page. */
function Numbers({
  week,
  lasts,
  comingUp,
}: {
  week: Home['week'];
  lasts: Lasts | null;
  comingUp: ComingItem[] | null;
}) {
  const { data: counts } = useCounts();
  const next = comingUp?.find((item) => item.type === 'post' || postsOf(item) > 0);
  const today = week?.at(-1)?.count;
  const yesterday = week?.at(-2)?.count ?? 0;
  const toReview = counts?.review?.total;
  const ready = counts?.ready?.total;
  return (
    <ul aria-label="At a glance" className="mb-8 grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Figure
        to="/review"
        label="To review"
        value={toReview}
        text={toReview === 0 ? 'All done' : 'Start reviewing'}
        isMain={Boolean(toReview)}
      />
      <Figure
        to="/posts/ready"
        label="Ready"
        value={ready}
        text={lasts ? <ShortLasts lasts={lasts} /> : 'No automation uses them'}
        isBad={lasts?.left === 0}
      />
      <Figure
        to="/posts/published"
        label="Posted today"
        value={today}
        text={`${number(yesterday)} yesterday`}
      />
      <Figure
        to="/posts/coming"
        label="Next to go out"
        value={next ? <TimeText at={timeOf(next)} form="clock" /> : 'Nothing'}
        text={next ? <NextText next={next} /> : 'Nothing is planned'}
      />
    </ul>
  );
}

function ShortLasts({ lasts: { left, perDay, until } }: { lasts: Lasts }) {
  if (left === 0) return 'None left for your automations';
  if (!until) return 'Last more than 60 days';
  const pace = perDay < 1 ? '' : `, ${number(Math.round(perDay))} a day`;
  return `Last until ${formatServerDate(until)}${pace}`;
}

function NextText({ next }: { next: ComingItem }) {
  const now = useNow();
  const away = distanceText(Math.max(0, Date.parse(timeOf(next)) - now.getTime()));
  if (next.type === 'post') return `${away}, ${next.post.title}`;
  const count = postsOf(next);
  return `${away}, ${count === 1 ? '1 image' : `${count} images`} from ${next.automation.name}`;
}

function Figure({
  to,
  label,
  value,
  text,
  isMain,
  isBad,
}: {
  to: string;
  label: string;
  /** Undefined while it is not known */
  value: ReactNode;
  text: ReactNode;
  isMain?: boolean;
  isBad?: boolean;
}) {
  return (
    <li>
      <Link
        to={to}
        className={cn(
          'flex h-full flex-col rounded-lg border bg-card p-4 transition-colors hover:bg-accent',
          isMain && 'border-primary/60'
        )}
      >
        <span className="text-second text-muted-foreground">{label}</span>
        <span className="mt-1 text-3xl font-semibold tabular-nums tracking-tight">
          {typeof value === 'number' ? number(value) : (value ?? '–')}
        </span>
        <span
          className={cn(
            'mt-1 line-clamp-2 text-second [overflow-wrap:anywhere]',
            isBad ? 'text-warning' : isMain ? 'text-primary' : 'text-muted-foreground'
          )}
        >
          {text}
        </span>
      </Link>
    </li>
  );
}

/** What went out on each day. One colour, as there is one thing to compare. */
function Week({ days }: { days: NonNullable<Home['week']> }) {
  const most = Math.max(1, ...days.map(({ count }) => count));
  const total = days.reduce((sum, { count }) => sum + count, 0);
  return (
    <div className="rounded-lg border bg-card p-4">
      <p>
        <span className="font-medium tabular-nums">{number(total)}</span>{' '}
        <span className="text-muted-foreground">
          {total === 1 ? 'post' : 'posts'} went out, {number(Math.round(total / days.length))} a day
        </span>
      </p>
      <ol className="mt-4 flex h-36">
        {days.map(({ day, count }, index) => {
          const name = formatServerDate(fromInputValues(day, '12:00'));
          const isToday = index === days.length - 1;
          return (
            <li
              key={day}
              title={`${name}: ${number(count)}`}
              className="group flex min-w-0 flex-1 flex-col items-center"
            >
              <span className="sr-only">{name}: </span>
              <span className="flex w-full flex-1 flex-col items-center justify-end">
                <span className="text-xs tabular-nums">{number(count)}</span>
                <span
                  aria-hidden="true"
                  style={{ height: `${(count / most) * 80}%` }}
                  className={cn(
                    'mt-1 w-full max-w-6 rounded-t transition-colors',
                    isToday
                      ? 'bg-foreground'
                      : 'bg-muted-foreground/60 group-hover:bg-foreground/80'
                  )}
                />
              </span>
              <span
                aria-hidden="true"
                className={cn(
                  'w-full border-t pt-1 text-center text-xs',
                  !isToday && 'text-muted-foreground'
                )}
              >
                {isToday ? 'Today' : name.split(' ')[0]}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** What waits in the other accounts of this browser */
function OtherAccounts() {
  const { id } = useAccount();
  const others = useSessionStore((state) => state.accounts).filter((other) => other.id !== id);
  if (others.length === 0) return null;
  return (
    <Block title="Your other accounts">
      <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {others.map((other) => (
          <li key={other.id}>
            <a
              href={addressInAccount(other, '/')}
              className="flex items-center gap-3 rounded-lg border bg-card px-4 py-3 transition-colors hover:bg-accent"
            >
              <AccountPicture account={other} />
              <span className="min-w-0">
                <span className="block truncate font-medium">{other.username}</span>
                <span className="block text-second text-muted-foreground">
                  {other.needsReconnect ? (
                    <span className="text-danger">Reconnect needed</span>
                  ) : (
                    <>
                      {other.toReview > 0
                        ? `${number(other.toReview)} to review`
                        : 'Nothing to review'}
                      {other.failed > 0 && (
                        <span className="text-danger"> · {number(other.failed)} failed</span>
                      )}
                    </>
                  )}
                </span>
              </span>
            </a>
          </li>
        ))}
      </ul>
    </Block>
  );
}

function WentOut({ posts, onOpen }: { posts: Posts; onOpen(id: string): void }) {
  return (
    <ul className="grid grid-cols-6 gap-1.5 sm:gap-2 lg:grid-cols-12">
      {posts.map((post) => (
        <li key={post.id}>
          <PublishedPicture post={post} onOpen={() => onOpen(post.id)} />
        </li>
      ))}
    </ul>
  );
}

function PublishedPicture({ post, onOpen }: { post: Posts[number]; onOpen(): void }) {
  const sentence = useSentence(post);
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`${post.title}, ${sentence[0].toLowerCase()}${sentence.slice(1)}`}
      title={`${post.title}. ${sentence}`}
      className="block w-full rounded"
    >
      <PostPicture post={post} className="w-full rounded" />
    </button>
  );
}
