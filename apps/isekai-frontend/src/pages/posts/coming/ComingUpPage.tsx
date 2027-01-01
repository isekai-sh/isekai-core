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
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Loader2, Pause } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { ComingPost, PostRow } from '@isekai/shared/api';
import { dayText } from '@isekai/shared/post-text';
import { ErrorState } from '@/components/ErrorState';
import { ScheduleWindow } from '@/components/post/ScheduleWindow';
import { ConfirmPublic } from '@/components/shared/ConfirmPublic';
import { EmptyState } from '@/components/shared/EmptyState';
import { ListSkeleton } from '@/components/shared/ListSkeleton';
import { MoreMenu, type MenuItem } from '@/components/shared/MoreMenu';
import { PauseDialog } from '@/components/shared/PauseDialog';
import { PostRowView } from '@/components/shared/PostRowView';
import { RefreshFailed } from '@/components/shared/RefreshFailed';
import { RefusedList } from '@/components/shared/RefusedList';
import { SelectionBar } from '@/components/shared/SelectionBar';
import { distanceText } from '@/components/shared/TimeText';
import { Button } from '@/components/ui/button';
import { useIsWide } from '@/hooks/use-mobile';
import { useCounts } from '@/hooks/useCounts';
import { useNow } from '@/hooks/useNow';
import { usePostActions } from '@/hooks/usePostActions';
import { usePostFromUrl } from '@/hooks/usePostFromUrl';
import { usePublishBlock } from '@/hooks/usePublishBlock';
import { useSelection } from '@/hooks/useSelection';
import { comingUp } from '@/lib/api/home';
import { connections } from '@/lib/api/keys';
import { comingUpKeys, connectionKeys } from '@/lib/query-keys';
import { formatServerDate, serverTimeZone, toInputValues } from '@/lib/timezone';
import { useAccount } from '@/stores/session';
import { ComingPostRow } from './ComingPostRow';
import { dayAfter, goingOut, groupByDay, isSkipped, type Day } from './days';
import { LastsText } from './LastsText';
import { RunGroupRow, RunRow } from './RunRow';

const DAYS = 14;
/** Nothing can be scheduled later */
const MAX_DAYS = 366;
const REFRESH_MS = 30_000;
/** The browser helper can take a post at any moment */
const WAITING_REFRESH_MS = 10_000;

const canChange = ({ state }: PostRow) => state === 'scheduled';

/** Everything that goes out and when. Inside PostsLayout, which has the title and the tabs. */
export default function ComingUpPage() {
  const query = useInfiniteQuery({
    // Starts with comingUpKeys.all, so an action refreshes it
    queryKey: [...comingUpKeys.all, 'days'],
    queryFn: ({ pageParam }) => comingUp.get({ from: pageParam, days: DAYS }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: ({ to }) =>
      to < dayAfter(toInputValues(new Date()).date, MAX_DAYS) ? dayAfter(to) : undefined,
    staleTime: 0,
    refetchInterval: ({ state }) =>
      state.data?.pages[0].waitingForHelper.length ? WAITING_REFRESH_MS : REFRESH_MS,
    placeholderData: keepPreviousData,
  });
  const { data: counts } = useCounts();
  const [isPausing, setPausing] = useState(false);
  const [changing, setChanging] = useState<PostRow[] | null>(null);
  const [publishing, setPublishing] = useState<PostRow[] | null>(null);
  const actions = usePostActions();
  const account = useAccount();
  const block = usePublishBlock();

  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  const posts = items.filter((item): item is ComingPost => item.type === 'post');
  const changeable = posts.map(({ post }) => post).filter(canChange);
  const selection = useSelection(changeable.map(({ id }) => id));
  const waiting = query.data?.pages[0].waitingForHelper ?? [];
  const { openPost } = usePostFromUrl(
    [...posts.map(({ post }) => post), ...waiting].map(({ id }) => id)
  );

  if (query.isPending) return <ListSkeleton kind="rows" />;
  if (!query.data) {
    return (
      <ErrorState
        title="Coming up could not be loaded"
        error={query.error}
        onRetry={query.refetch}
      />
    );
  }

  const [{ lasts, pause }] = query.data.pages;
  const skipped = items.filter(isSkipped).length;
  const chosen = changeable.filter(({ id }) => selection.has(id));
  const unschedule = async (ids: string[]) => {
    const { refused } = await actions.unschedule(ids);
    selection.keep(refused.map(({ id }) => id).filter((id) => selection.has(id)));
  };
  const publish = async (ids: string[]) => {
    const { refused } = await actions.publish(ids);
    selection.keep(refused.map(({ id }) => id).filter((id) => selection.has(id)));
  };
  const actionsOf = (rows: PostRow[]): MenuItem[] => [
    { label: 'Change time', onClick: () => setChanging(rows) },
    { label: 'Unschedule', onClick: () => void unschedule(rows.map(({ id }) => id)) },
    { label: 'Publish now', onClick: () => setPublishing(rows), disabledReason: block },
  ];
  const isEmpty = items.length === 0 && waiting.length === 0;
  const isNothing = isEmpty && !counts?.coming.total;
  const shownDays = query.data.pages.length * DAYS;

  return (
    <>
      {(!isNothing || pause) && (
        <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2">
          <p className="mr-auto">
            <LastsText lasts={lasts} />
          </p>
          <Button variant="outline" onClick={() => setPausing(true)}>
            <Pause />
            {pause ? 'Change the pause' : 'Pause posting'}
          </Button>
        </div>
      )}
      {query.isRefetchError && <RefreshFailed error={query.error} onRetry={query.refetch} />}
      <RefusedList refused={actions.refused} onClose={actions.clearRefused} />

      {isNothing ? (
        <EmptyState
          title="Nothing is planned."
          text="Give Ready posts a time, or let an automation take them."
          action={<PlanSomething />}
        />
      ) : (
        <>
          {skipped > 0 && (
            <p className="mb-4 text-muted-foreground">
              {pause && pause.until === null
                ? 'Automations skip their times until you resume posting.'
                : `Automations skip ${skipped === 1 ? '1 time' : `${skipped} times`} while posting is paused.`}
            </p>
          )}
          {goingOut(items).length === 0 && (
            <p className="py-8 text-center text-muted-foreground">
              Nothing goes out in the next {shownDays} days.
            </p>
          )}
          {groupByDay(items).map((day) => (
            <DaySection
              key={day.day}
              day={day}
              actionsOf={actionsOf}
              selection={selection}
              onOpen={openPost}
            />
          ))}
          {items.some(({ type }) => type === 'run') && (
            <p className="mt-4 text-second text-muted-foreground">
              Dashed rows are planned by automations. Likely images are the ones they take if Ready
              does not change.
            </p>
          )}
          {query.isFetchNextPageError && (
            <ErrorState
              compact
              title="More days could not be loaded"
              error={query.error}
              onRetry={query.fetchNextPage}
            />
          )}
          {query.hasNextPage && !query.isFetchNextPageError && (
            <div className="mt-4 flex justify-center">
              <Button
                variant="outline"
                disabled={query.isFetchingNextPage}
                onClick={() => void query.fetchNextPage()}
              >
                {query.isFetchingNextPage && <Loader2 className="animate-spin" />}
                Show {DAYS} more days
              </Button>
            </div>
          )}
          {waiting.length > 0 && <WaitingForHelper posts={waiting} onOpen={openPost} />}
        </>
      )}

      <SelectionBar
        count={selection.count}
        total={changeable.length}
        onSelectAll={() => selection.selectAll()}
        onClear={selection.clear}
        actions={actionsOf(chosen).map((action) => ({ ...action, onClick: action.onClick! }))}
      />
      {isPausing && <PauseDialog onClose={() => setPausing(false)} />}
      {changing && (
        <ScheduleWindow posts={changing} mode="change" onClose={() => setChanging(null)} />
      )}
      <ConfirmPublic
        open={publishing !== null}
        title={
          publishing?.length === 1
            ? `Publish "${publishing[0].title}" now?`
            : `Publish ${publishing?.length ?? 0} posts now?`
        }
        account={account}
        posts={publishing ?? []}
        confirmLabel={`Publish to ${account.username}`}
        onConfirm={() => publish(publishing!.map(({ id }) => id))}
        onClose={() => setPublishing(null)}
      />
    </>
  );
}

/** The two ways to get something planned */
export function PlanSomething({ isQuiet = false }: { isQuiet?: boolean }) {
  return (
    <>
      <Button variant={isQuiet ? 'outline' : 'default'} asChild>
        <Link to="/posts/ready">Schedule posts</Link>
      </Button>
      <Button variant="outline" asChild>
        <Link to="/automations/new">New automation</Link>
      </Button>
    </>
  );
}

function DaySection({
  day: { day, at, posts, entries },
  actionsOf,
  selection,
  onOpen,
}: {
  day: Day;
  actionsOf(posts: PostRow[]): MenuItem[];
  selection: ReturnType<typeof useSelection>;
  onOpen(id: string): void;
}) {
  const now = useNow();
  const isWide = useIsWide();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const name = dayText(new Date(at), serverTimeZone(), now);
  const date = formatServerDate(at);

  const toggle = (key: string) =>
    setOpen((before) => {
      const next = new Set(before);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  return (
    <section aria-labelledby={`day-${day}`} className="mb-6">
      <h2
        id={`day-${day}`}
        className="sticky top-[59px] z-10 flex items-baseline gap-2 border-b bg-background py-2 text-base"
      >
        {name}
        {name !== date && <span className="text-sm font-normal text-muted-foreground">{date}</span>}
        <span className="ml-auto text-sm font-normal tabular-nums text-muted-foreground">
          {posts === 1 ? '1 post' : `${posts} posts`}
        </span>
      </h2>
      {entries.map((entry) => {
        if (entry.type === 'post') {
          const { post } = entry;
          const [changeTime, ...rest] = canChange(post) ? actionsOf([post]) : [];
          return (
            <ComingPostRow
              key={post.id}
              item={entry}
              onOpen={() => onOpen(post.id)}
              selected={selection.has(post.id)}
              onToggle={changeTime ? (event) => selection.toggle(post.id, event) : undefined}
              actions={
                changeTime && (
                  <>
                    {isWide && (
                      <Button size="sm" variant="outline" onClick={changeTime.onClick}>
                        {changeTime.label}
                      </Button>
                    )}
                    <MoreMenu
                      label={`More for ${post.title}`}
                      items={isWide ? rest : [changeTime, ...rest]}
                    />
                  </>
                )
              }
            />
          );
        }
        if (entry.type === 'run') {
          return <RunRow key={`${entry.automation.id}-${entry.at}`} run={entry} hasRoom />;
        }
        const isOpen = open.has(entry.key);
        return (
          <div key={entry.key}>
            <RunGroupRow
              runs={entry.runs}
              isOpen={isOpen}
              onToggle={() => toggle(entry.key)}
              hasRoom
            />
            {isOpen && (
              <div className="ml-4 border-l pl-3">
                {entry.runs.map((run) => (
                  <RunRow key={run.at} run={run} />
                ))}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}

function WaitingForHelper({ posts, onOpen }: { posts: PostRow[]; onOpen(id: string): void }) {
  const now = useNow();
  const { data } = useQuery({
    queryKey: connectionKeys.all,
    queryFn: connections.get,
    staleTime: 0,
    refetchInterval: WAITING_REFRESH_MS,
  });
  const helper = data?.helper;
  const isSilent = helper?.state === 'silent' || helper?.state === 'never';
  return (
    <section aria-labelledby="waiting" className="mt-8">
      <h2 id="waiting" className="text-base">
        Waiting for your browser helper{' '}
        <span className="font-normal text-muted-foreground">{posts.length}</span>
      </h2>
      <div className="mb-2 flex flex-wrap items-center gap-2 border-b pb-2 text-second text-muted-foreground">
        <p className="mr-auto">
          It sends them to your subscribers while your browser is open.{' '}
          {helper?.lastSeenAt ? (
            <span className={isSilent ? 'text-warning' : undefined}>
              Last seen {distanceText(Date.parse(helper.lastSeenAt) - now.getTime())}.
            </span>
          ) : (
            helper && <span className="text-warning">It was never seen.</span>
          )}
        </p>
        {isSilent && (
          <Button size="sm" variant="outline" asChild>
            <Link to="/settings/connections">How to fix</Link>
          </Button>
        )}
      </div>
      {posts.map((post) => (
        <PostRowView
          key={post.id}
          post={post}
          note={`For subscribers of ${post.audience?.tiers.join(', ') || 'any tier'}`}
          onOpen={() => onOpen(post.id)}
        />
      ))}
    </section>
  );
}
