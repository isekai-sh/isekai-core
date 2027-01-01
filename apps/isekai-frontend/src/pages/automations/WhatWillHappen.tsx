import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useDebounce } from 'use-debounce';
import type { AutomationPreview, ComingRun } from '@isekai/shared/api';
import { automationProblems, automationSentence } from '@isekai/shared/automation-text';
import { ErrorState } from '@/components/ErrorState';
import { ListSkeleton } from '@/components/shared/ListSkeleton';
import { PostPicture } from '@/components/shared/PostPicture';
import { TimeText } from '@/components/shared/TimeText';
import { automations } from '@/lib/api/automations';
import { automationKeys } from '@/lib/query-keys';
import { formatServerDate } from '@/lib/timezone';
import { cn } from '@/lib/utils';
import { count } from './run-text';
import { suggestName, type Settings } from './settings';

const WAIT_MS = 400;
/** With the number of the others, they fit on one line. */
const MAX_PICTURES = 4;

interface WhatWillHappenProps {
  settings: Settings;
  /** Of the automation that is edited */
  id?: string;
  saved?: Settings;
}

/** The next runs with the settings as they are in the form, before anything is saved. */
export function WhatWillHappen({ settings, id, saved }: WhatWillHappenProps) {
  const [later] = useDebounce(settings, WAIT_MS);
  // As if it were on, or there would be nothing to show
  const input = { ...later, name: later.name || suggestName(later), on: true, id };
  const isComplete =
    Object.keys(automationProblems(input, saved && { ...saved, on: true })).length === 0;
  const canDescribe = !Object.keys(
    automationProblems({ ...settings, name: 'x', on: true }, saved && { ...saved, on: true })
  ).some((path) => /^(schedule|audience)/.test(path));
  const query = useQuery({
    queryKey: [...automationKeys.all, 'preview', input],
    queryFn: () => automations.preview(input),
    enabled: isComplete,
    staleTime: 0,
    placeholderData: keepPreviousData,
  });
  const preview = query.data;
  // The same problem at every time is said once
  const first = preview?.runs[0]?.blocked ?? null;
  const block = preview?.runs.every(({ blocked }) => blocked?.text === first?.text) ? first : null;
  const isOld = later !== settings || query.isPlaceholderData;

  return (
    <section aria-labelledby="what-will-happen" className="rounded-lg border bg-card p-4">
      <h2 id="what-will-happen" className="text-base font-semibold leading-6">
        What will happen
      </h2>
      {canDescribe && (
        <p className="mt-1 text-sm" aria-live="polite">
          {automationSentence(settings)}
        </p>
      )}
      <div className={cn('mt-3', isOld && 'opacity-60')}>
        {!isComplete ? (
          <p className="text-sm text-muted-foreground">
            The next posts show up here once the settings are complete.
          </p>
        ) : query.isError && (!preview || query.isPlaceholderData) ? (
          <ErrorState
            compact
            title="The next posts could not be loaded"
            error={query.error}
            onRetry={query.refetch}
            isRetrying={query.isFetching}
          />
        ) : !preview ? (
          <ListSkeleton kind="rows" count={4} />
        ) : (
          <>
            {preview.runs.length === 0 && (
              <p className="text-sm text-muted-foreground">Nothing in the next weeks.</p>
            )}
            {block && <p className="mb-3 text-sm text-warning">{block.text}</p>}
            <ol>
              {preview.runs.map((run) => (
                <NextRun key={`${run.at} ${run.wanted}`} run={run} isBlockShown={block !== null} />
              ))}
            </ol>
            <p className="mt-3 text-[13px] leading-[18px] text-muted-foreground">
              {lastsText(preview)}
            </p>
          </>
        )}
      </div>
    </section>
  );
}

function lastsText({ runs, lasts, sharedWith }: AutomationPreview): string {
  const pictures = runs.some(({ likely }) => likely.length > 0)
    ? 'These images are the likely ones, as things are now.'
    : '';
  const images = lasts
    ? lasts.left === 0
      ? 'You have no Ready images.'
      : `Your ${count(lasts.left, 'Ready image')} ${
          lasts.until
            ? `last until ${formatServerDate(lasts.until)}`
            : `${lasts.left === 1 ? 'lasts' : 'last'} more than 60 days`
        }.`
    : '';
  const others =
    sharedWith > 0
      ? `${sharedWith === 1 ? '1 other automation takes' : `${sharedWith} other automations take`} from the same images.`
      : '';
  return [pictures, images, others].filter(Boolean).join(' ');
}

function NextRun({ run, isBlockShown }: { run: ComingRun; isBlockShown: boolean }) {
  const { at, likely, wanted, available, takes, blocked } = run;
  const shown = likely.slice(0, MAX_PICTURES);
  const more = Math.min(available, wanted) - shown.length;
  return (
    <li className="flex items-center gap-3 border-t py-2 text-sm">
      <span className="w-28 shrink-0">
        {/* The sentence above says how much later it can be */}
        <TimeText at={at} />
      </span>
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
        {blocked && !isBlockShown ? (
          <span className="text-warning">{blocked.text}</span>
        ) : takes === 'random' && available > 0 ? (
          <span>
            {Math.min(wanted, available)} of {available}, at random
          </span>
        ) : (
          <>
            {shown.map((post) => (
              <span key={post.id} title={post.title}>
                <PostPicture post={post} className="h-9 w-9 rounded text-xs" />
                <span className="sr-only">{post.title}</span>
              </span>
            ))}
            {more > 0 && <span className="text-muted-foreground">+{more}</span>}
            {likely.length === 1 && more <= 0 && (
              <span aria-hidden="true" className="min-w-0 flex-1 truncate text-muted-foreground">
                {likely[0].title}
              </span>
            )}
          </>
        )}
        {(!blocked || isBlockShown) && available < wanted && (
          <span className="text-warning">
            {available === 0 ? 'No image left' : `only ${available} of ${wanted} left`}
          </span>
        )}
      </span>
    </li>
  );
}
