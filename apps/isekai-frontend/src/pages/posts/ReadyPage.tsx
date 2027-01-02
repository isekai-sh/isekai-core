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

import { type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpDown, X } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAddImages } from '@/components/add/add-images';
import { MAX_TO_SCHEDULE } from '@/components/post/ScheduleWindow';
import { whenText } from '@/components/post/when';
import { EmptyState } from '@/components/shared/EmptyState';
import { PostCard } from '@/components/shared/PostCard';
import { Button } from '@/components/ui/button';
import { useCounts } from '@/hooks/useCounts';
import { useNow } from '@/hooks/useNow';
import type { ListQuery } from '@/lib/post-lists';
import { automations } from '@/lib/api/automations';
import { automationKeys } from '@/lib/query-keys';
import { cn } from '@/lib/utils';
import { PostPageList } from './PostPageList';
import { usePostPage, useSearchInTab } from './usePostPage';

/** What you kept: a grid to choose from, and who else takes from it. */
export default function ReadyPage() {
  const [params, setParams] = useSearchParams();
  const { data: counts } = useCounts();
  const addImages = useAddImages((state) => state.open);
  const q = useSearchInTab();
  const upload = params.get('upload') ?? undefined;
  const query: ListQuery = {
    tab: 'ready',
    ...(q ? { q } : {}),
    ...(params.get('unchecked') ? { unchecked: true } : {}),
    ...(params.get('private') ? { private: true } : {}),
    ...(upload ? { upload } : {}),
    ...(params.get('sort') === 'oldest' ? { sort: 'oldest' as const } : {}),
  };
  const page = usePostPage(query);
  const { list, selection, actions, ask, settle } = page;
  const isFiltered = Boolean(q || query.unchecked || query.private || upload);

  const set = (name: string, value: string | null) =>
    setParams(
      (before) => {
        const next = new URLSearchParams(before);
        if (value) next.set(name, value);
        else next.delete(name);
        return next;
      },
      { replace: true }
    );
  const showAll = () =>
    setParams(params.get('sort') ? { sort: params.get('sort')! } : {}, { replace: true });

  const unchecked = counts?.unchecked ?? 0;
  // Nothing to say about, filter or order
  const hasNone = !isFiltered && !list.isPending && list.posts.length === 0;
  return (
    <>
      {!hasNone && (
        <>
          <div className="mb-4 space-y-1 text-sm text-muted-foreground">
            <Takers isPaused={Boolean(counts?.paused)} />
            {unchecked > 0 && (
              <p>
                {unchecked.toLocaleString('en-US')} not looked at yet. Automations use them when the
                others run out.{' '}
                <Link
                  to="/review?set=unchecked"
                  className="text-foreground underline underline-offset-4"
                >
                  Look at them
                </Link>
              </p>
            )}
          </div>

          <div className="mb-4 flex flex-wrap items-center gap-2">
            {(unchecked > 0 || query.unchecked) && (
              <Chip
                isOn={Boolean(query.unchecked)}
                onClick={() => set('unchecked', query.unchecked ? null : '1')}
              >
                Not looked at yet
              </Chip>
            )}
            {upload && (
              <Chip isOn onClick={() => set('upload', null)}>
                This upload
              </Chip>
            )}
            <Chip
              isOn={Boolean(query.private)}
              onClick={() => set('private', query.private ? null : '1')}
            >
              Private on DeviantArt
            </Chip>
            {isFiltered && list.total !== undefined && (
              <span className="text-sm tabular-nums text-muted-foreground" aria-live="polite">
                {list.total === 1 ? '1 image' : `${list.total.toLocaleString('en-US')} images`}
              </span>
            )}
            <Button
              variant="ghost"
              className="px-3 sm:ml-auto"
              aria-label={`Order: ${query.sort === 'oldest' ? 'oldest' : 'newest'} first. Turn it around`}
              onClick={() => set('sort', query.sort === 'oldest' ? null : 'oldest')}
            >
              <ArrowUpDown />
              {query.sort === 'oldest' ? 'Oldest first' : 'Newest first'}
            </Button>
          </div>
        </>
      )}

      <PostPageList
        page={page}
        kind="grid"
        empty={
          isFiltered ? (
            <EmptyState
              title="No Ready image matches this."
              action={
                <Button variant="outline" onClick={showAll}>
                  Show all Ready images
                </Button>
              }
            />
          ) : (
            <EmptyState
              title="No Ready images."
              text="Approve some in Review or add them."
              action={
                <span className="flex flex-wrap justify-center gap-2">
                  <Button onClick={() => addImages()}>Add images</Button>
                  {(counts?.review?.total ?? 0) > 0 && (
                    <Button variant="outline" asChild>
                      <Link to="/review">Open Review</Link>
                    </Button>
                  )}
                </span>
              }
            />
          )
        }
        selectionActions={[
          {
            label: 'Schedule',
            onClick: () => void ask('schedule'),
            disabledReason:
              selection.count > MAX_TO_SCHEDULE ? `At most ${MAX_TO_SCHEDULE} at once` : undefined,
          },
          { label: 'Tags', onClick: () => void ask('tags') },
          { label: 'Folder', onClick: () => void ask('folder') },
          { label: 'Description', onClick: () => void ask('description') },
          {
            label: 'Publish now',
            onClick: () => void ask('publish'),
            disabledReason: counts?.paused ? 'Posting is paused' : undefined,
          },
          {
            label: 'Reject',
            onClick: () => void actions.reject(page.chosenIds()).then((result) => settle(result)),
          },
        ]}
      >
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
          {list.posts.map((post) => (
            <div key={post.id} data-post={post.id} className="min-w-0">
              <PostCard
                post={post}
                selected={selection.has(post.id)}
                onOpen={() => page.openPost(post.id)}
                onToggle={(event) => selection.toggle(post.id, event)}
              />
            </div>
          ))}
        </div>
      </PostPageList>
    </>
  );
}

const MAX_NAMES = 3;

/** "Daily gallery and Evening set take images from here. Next: today 19:30." */
function Takers({ isPaused }: { isPaused: boolean }) {
  const { data } = useQuery({ queryKey: automationKeys.list, queryFn: automations.list });
  const now = useNow();
  const takers = data?.automations?.filter(({ on }) => on);
  if (!takers) return null;
  if (takers.length === 0) return <p>Nothing here goes out until you schedule it.</p>;

  const names = takers.map(({ name }) => name);
  const shown =
    names.length > MAX_NAMES
      ? [...names.slice(0, MAX_NAMES - 1), `${names.length - MAX_NAMES + 1} more automations`]
      : names;
  const all = shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0];
  const next = takers
    .filter(({ block, nextAt }) => !block && nextAt)
    .map(({ nextAt }) => nextAt!)
    .sort()[0];
  return (
    <p>
      <span className="text-foreground">{all}</span> {names.length > 1 ? 'take' : 'takes'} images
      from here.{' '}
      {isPaused ? (
        'Posting is paused.'
      ) : next ? (
        `Next: ${whenText(next, now)}.`
      ) : (
        <Link to="/automations" className="text-foreground underline underline-offset-4">
          {names.length > 1 ? 'None of them can post now' : 'It cannot post now'}
        </Link>
      )}
    </p>
  );
}

function Chip({
  isOn,
  onClick,
  children,
}: {
  isOn: boolean;
  onClick(): void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={isOn}
      onClick={onClick}
      className={cn(
        'flex h-9 items-center gap-1 rounded-full border border-input px-3 text-sm font-normal hover:bg-secondary',
        isOn && 'border-primary bg-secondary font-medium'
      )}
    >
      {children}
      {isOn && <X className="h-4 w-4" aria-hidden="true" />}
    </button>
  );
}
