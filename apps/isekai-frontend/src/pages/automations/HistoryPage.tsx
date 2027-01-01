import { useMemo, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { dayText } from '@isekai/shared/post-text';
import type { RunRow } from '@isekai/shared/api';
import { useAddImages } from '@/components/add/add-images';
import { ErrorState } from '@/components/ErrorState';
import { LoadMore } from '@/components/LoadMore';
import { EmptyState } from '@/components/shared/EmptyState';
import { ListSkeleton } from '@/components/shared/ListSkeleton';
import { PageHeader } from '@/components/shared/PageHeader';
import { PostPicture } from '@/components/shared/PostPicture';
import { PostRowView } from '@/components/shared/PostRowView';
import { TimeText } from '@/components/shared/TimeText';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { useNow } from '@/hooks/useNow';
import { usePostFromUrl } from '@/hooks/usePostFromUrl';
import { automations, history } from '@/lib/api/automations';
import { automationKeys, historyKeys } from '@/lib/query-keys';
import { formatServerDate, serverTimeZone } from '@/lib/timezone';
import { cn } from '@/lib/utils';
import { AUTOMATION_TABS } from './AutomationsPage';
import { Choice } from './Choice';
import { isProblem, runReason, runText } from './run-text';

const REFRESH_MS = 10_000;
/** With more pages than this loaded, somebody is reading old runs. */
const MAX_REFRESHED_PAGES = 2;

function useRuns(filter: { automation?: string; problems?: boolean }) {
  const query = useInfiniteQuery({
    queryKey: historyKeys.list(filter),
    queryFn: ({ pageParam }) => history.list({ ...filter, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next ?? undefined,
    staleTime: 0,
    refetchInterval: ({ state }) =>
      (state.data?.pages.length ?? 0) <= MAX_REFRESHED_PAGES && REFRESH_MS,
  });
  const runs = useMemo(() => {
    const byId = new Map<string, RunRow>();
    for (const page of query.data?.pages ?? []) for (const run of page.items) byId.set(run.id, run);
    return [...byId.values()];
  }, [query.data]);
  return { ...query, runs };
}

/** Every planned time of every automation, also those that posted nothing, with the reason. */
export default function HistoryPage() {
  const [params, setParams] = useSearchParams();
  const automation = params.get('automation') ?? undefined;
  const problems = params.get('problems') === '1' || undefined;
  const set = (name: string, value: string) =>
    setParams(
      (before) => {
        const next = new URLSearchParams(before);
        if (value) next.set(name, value);
        else next.delete(name);
        return next;
      },
      { replace: true }
    );

  const query = useRuns({ automation, problems });
  const { data } = useQuery({ queryKey: automationKeys.list, queryFn: automations.list });
  const names = [...(data?.automations ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  const isFiltered = Boolean(automation || problems);

  return (
    <>
      <PageHeader title="History" tabs={AUTOMATION_TABS} />
      {(names.length > 0 || isFiltered) && (
        <div className="mb-2 flex flex-wrap items-center gap-x-6 gap-y-2">
          <Choice
            label="Automation"
            value={automation ?? ''}
            onChange={(id) => set('automation', id)}
            className="w-full sm:w-64"
            options={[
              { value: '', label: 'All automations' },
              ...(automation && !names.some(({ id }) => id === automation)
                ? [{ value: automation, label: data ? 'A deleted automation' : 'One automation' }]
                : []),
              ...names.map(({ id, name }) => ({ value: id, label: name })),
            ]}
          />
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <Checkbox
              checked={Boolean(problems)}
              onCheckedChange={(checked) => set('problems', checked === true ? '1' : '')}
              className="h-5 w-5"
            />
            Only problems
          </label>
        </div>
      )}
      {query.isPending ? (
        <ListSkeleton kind="rows" count={8} />
      ) : !query.data ? (
        <ErrorState
          title="The history could not be loaded"
          error={query.error}
          onRetry={query.refetch}
          isRetrying={query.isFetching}
        />
      ) : query.runs.length === 0 ? (
        isFiltered ? (
          <EmptyState
            title={problems ? 'No problems' : 'This automation has not run yet'}
            text={problems ? 'Every run did what it should.' : undefined}
            action={
              <Button variant="outline" onClick={() => setParams({}, { replace: true })}>
                Show all
              </Button>
            }
          />
        ) : (
          <EmptyState
            title="No automation has run yet"
            text="Every planned time shows up here, also one that posted nothing, with the reason."
            action={
              names.length === 0 && (
                <Button asChild>
                  <Link to="/automations/new">New automation</Link>
                </Button>
              )
            }
          />
        )
      ) : (
        <>
          <RunList runs={query.runs} />
          <LoadMore {...query} />
        </>
      )}
    </>
  );
}

function RunList({ runs }: { runs: RunRow[] }) {
  const now = useNow();
  const [openId, setOpenId] = useState<string | null>(null);
  const timeZone = serverTimeZone();
  const days: { day: string; runs: RunRow[] }[] = [];
  for (const run of runs) {
    const day = dayText(new Date(run.plannedFor), timeZone, now);
    if (days[days.length - 1]?.day === day) days[days.length - 1].runs.push(run);
    else days.push({ day, runs: [run] });
  }
  // One button is enough for a whole list of the same problem
  const firstWithoutImages = runs.find(({ reason }) => reason?.code === 'no_images')?.id;

  return (
    <>
      {days.map(({ day, runs: ofDay }) => (
        <section key={day} aria-label={day}>
          <h2 className="border-b pb-2 pt-4 text-base font-semibold leading-6">{day}</h2>
          <ul>
            {ofDay.map((run) => (
              <RunView
                key={run.id}
                run={run}
                isOpen={openId === run.id}
                onToggle={() => setOpenId(openId === run.id ? null : run.id)}
                hasFix={run.id === firstWithoutImages}
              />
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

function RunView({
  run,
  isOpen,
  onToggle,
  hasFix,
}: {
  run: RunRow;
  isOpen: boolean;
  onToggle(): void;
  hasFix: boolean;
}) {
  const openAddImages = useAddImages((state) => state.open);
  const { automation, plannedFor, plannedUntil, manual, sample, taken } = run;
  const reason = runReason(run);
  const isBad = isProblem(run);
  const dayOf = (at: string) => formatServerDate(at);
  const isSameDay = plannedUntil !== null && dayOf(plannedUntil) === dayOf(plannedFor);
  // A run without posts has nothing to open
  const canOpen = sample.length > 0;
  const content = (
    <>
      <span className="w-14 shrink-0 text-sm tabular-nums">
        <TimeText at={plannedFor} form="clock" />
      </span>
      <span className="min-w-0 flex-1 text-sm">
        <span className="block font-medium [overflow-wrap:anywhere]">{automation.name}</span>
        <span className={cn('block', isBad ? 'text-warning' : 'text-muted-foreground')}>
          {manual && 'Run now: '}
          {runText(run)}
          {plannedUntil && plannedUntil !== plannedFor && (
            <>
              , <TimeText at={plannedFor} form="clock" /> to{' '}
              <TimeText at={plannedUntil} form={isSameDay ? 'clock' : 'day'} />
            </>
          )}
          {reason && `. ${reason}`}
        </span>
      </span>
      {canOpen && (
        <span className="flex shrink-0 items-center gap-1">
          {sample.slice(0, 4).map((post, index) => (
            <PostPicture
              key={post.id}
              post={post}
              className={cn('h-10 w-10 rounded text-xs', index > 0 && 'hidden sm:flex')}
            />
          ))}
          {taken > 4 && (
            <span className="hidden text-[13px] text-muted-foreground sm:inline">+{taken - 4}</span>
          )}
          <ChevronRight
            aria-hidden="true"
            className={cn('h-4 w-4 transition-transform', isOpen && 'rotate-90')}
          />
        </span>
      )}
    </>
  );
  const row = 'flex w-full items-center gap-3 py-3 text-left font-normal';

  return (
    <li className="border-b">
      <div className="flex flex-wrap items-center">
        {canOpen ? (
          <button
            type="button"
            aria-expanded={isOpen}
            onClick={onToggle}
            className={cn(
              row,
              'rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
            )}
          >
            {content}
          </button>
        ) : (
          <div className={cn(row, hasFix && 'sm:w-auto sm:flex-1')}>{content}</div>
        )}
        {hasFix && (
          <Button
            variant="outline"
            size="sm"
            className="mb-3 ml-[68px] h-11 sm:my-0 sm:ml-3 sm:h-8"
            onClick={() => openAddImages()}
          >
            Add images
          </Button>
        )}
      </div>
      {isOpen && <RunPosts run={run} />}
    </li>
  );
}

/** The posts of a run, each with what became of it. */
function RunPosts({ run }: { run: RunRow }) {
  const query = useQuery({
    queryKey: historyKeys.detail(run.id),
    queryFn: () => history.get(run.id),
    staleTime: 0,
  });
  const posts = query.data?.posts;
  const { openPost } = usePostFromUrl(posts?.map(({ id }) => id));
  if (query.isPending) return <ListSkeleton kind="rows" count={run.sample.length} />;
  if (!posts) {
    return (
      <ErrorState
        compact
        title="The posts could not be loaded"
        error={query.error}
        onRetry={query.refetch}
      />
    );
  }
  return (
    <div className="pb-3 pl-2 sm:pl-[68px]">
      {posts.map((post) => (
        <PostRowView key={post.id} post={post} onOpen={() => openPost(post.id)} />
      ))}
      {posts.length < run.taken && (
        <p className="pt-2 text-[13px] text-muted-foreground">
          {run.taken - posts.length} more were deleted or planned again since.
        </p>
      )}
    </div>
  );
}
