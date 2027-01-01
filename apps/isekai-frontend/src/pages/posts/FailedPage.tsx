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

import { useEffect } from 'react';
import type { PostRow } from '@isekai/shared/api';
import { ReconnectButton } from '@/components/post/ReconnectButton';
import { EmptyState } from '@/components/shared/EmptyState';
import { MoreMenu } from '@/components/shared/MoreMenu';
import { PostRowView } from '@/components/shared/PostRowView';
import { TimeText } from '@/components/shared/TimeText';
import { Button } from '@/components/ui/button';
import { useCounts } from '@/hooks/useCounts';
import { useSentPosts } from '@/lib/sent-posts';
import { useAccount } from '@/stores/session';
import { byCause, type FailureGroup } from './failure-groups';
import { PostPageList } from './PostPageList';
import { usePostPage, useSearchInTab, type PostPage } from './usePostPage';

/** So that a group counts all its posts. More than this load while scrolling. */
const MAX_LOADED = 1000;
const PAUSED = 'Posting is paused';
/** One that may be live is looked at first, each by itself. */
const canChoose = ({ problem }: PostRow) => problem?.fix !== 'answer';

/** What did not go out, by cause, with the one thing that helps. */
export default function FailedPage() {
  const q = useSearchInTab();
  const page = usePostPage({ tab: 'failed', limit: 100, ...(q ? { q } : {}) }, canChoose);
  const { list, actions, settle } = page;
  const { data: counts } = useCounts();
  const sent = useSentPosts();

  const { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } = list;
  const loadsMore = hasNextPage && list.posts.length < MAX_LOADED;
  useEffect(() => {
    if (loadsMore && !isFetching && !isFetchNextPageError) void fetchNextPage();
  }, [loadsMore, isFetching, isFetchNextPageError, fetchNextPage]);

  const groups = byCause(list.posts, q ? [] : Object.values(sent));
  const content = groups.map((group) => (
    <Group key={group.key} group={group} page={page} isPaused={Boolean(counts?.paused)} />
  ));

  return (
    <PostPageList
      page={page}
      kind="rows"
      empty={
        groups.length > 0 ? (
          content
        ) : (
          <EmptyState title={q ? `Nothing failed that matches "${q}".` : 'Nothing failed.'} />
        )
      }
      selectionActions={[
        {
          label: 'Retry',
          onClick: () => void actions.retry(page.chosen).then((result) => settle(result)),
          disabledReason: counts?.paused ? PAUSED : undefined,
        },
        { label: 'Schedule', onClick: () => void page.ask('schedule') },
        {
          label: 'Back to Ready',
          onClick: () => void actions.toReady(page.chosenIds()).then((result) => settle(result)),
        },
        {
          label: 'Delete for good',
          danger: true,
          onClick: () => void page.ask('delete'),
        },
      ]}
    >
      {content}
    </PostPageList>
  );
}

function Group({
  group: { problem, failed, sent },
  page,
  isPaused,
}: {
  group: FailureGroup;
  page: PostPage;
  isPaused: boolean;
}) {
  const { needsReconnect } = useAccount();
  const { selection, actions, settle } = page;
  const fix = problem?.fix ?? 'retry';
  const count = failed.length + sent.length;
  const needsLogin = fix === 'reconnect' && needsReconnect;
  const isOwnFix = fix === 'edit' || fix === 'answer';
  const label = fix === 'edit' ? `Fix ${problem?.field ?? 'it'}` : 'Check';

  return (
    <section className="mb-6">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b pb-3">
        <div className="min-w-0 flex-1 basis-60">
          <h2 className="text-base font-semibold [overflow-wrap:anywhere]">
            {problem?.text ?? 'No reason was saved'}
          </h2>
          <p className="text-sm text-muted-foreground">
            {count === 1 ? '1 post' : `${count} posts`}
            {needsLogin && '. Reconnect, then retry them here.'}
            {fix === 'answer' && '. Nothing is sent again before you have looked.'}
          </p>
        </div>
        {needsLogin ? (
          <ReconnectButton />
        ) : failed.length === 0 ? null : isOwnFix ? (
          failed.length === 1 && (
            <Button onClick={() => page.openPost(failed[0].id)}>{label}</Button>
          )
        ) : (
          <span className="flex items-center gap-3">
            {isPaused && <span className="text-sm text-muted-foreground">{PAUSED}</span>}
            <Button
              disabled={isPaused || actions.isBusy}
              onClick={() => void actions.retry(failed).then((result) => settle(result))}
            >
              {failed.length === 1 ? 'Retry' : `Retry all ${failed.length}`}
            </Button>
          </span>
        )}
      </div>
      {sent.map((post) => (
        <div key={post.id} data-post={post.id}>
          <PostRowView post={post} onOpen={() => page.openPost(post.id)} />
        </div>
      ))}
      {failed.map((post) => (
        <div key={post.id} data-post={post.id}>
          <PostRowView
            post={post}
            note={<FailedNote post={post} />}
            selected={selection.has(post.id)}
            onOpen={() => page.openPost(post.id)}
            onToggle={canChoose(post) ? (event) => selection.toggle(post.id, event) : undefined}
            actions={
              <>
                {isOwnFix && failed.length > 1 && (
                  <Button variant="outline" onClick={() => page.openPost(post.id)}>
                    {label}
                  </Button>
                )}
                <MoreMenu label={`More for ${post.title}`} items={menuOf(post, page, isPaused)} />
              </>
            }
          />
        </div>
      ))}
    </section>
  );
}

function FailedNote({ post: { problem, audience } }: { post: PostRow }) {
  return (
    <>
      {problem ? <TimeText at={problem.at} /> : 'Time not known'}
      {audience && `, for subscribers of ${audience.tiers.join(', ')}`}
    </>
  );
}

function menuOf(post: PostRow, page: PostPage, isPaused: boolean) {
  const remove = {
    label: 'Delete for good',
    danger: true,
    onClick: () => void page.ask('delete', [post]),
  };
  if (post.problem?.fix === 'answer') return [remove];
  return [
    {
      label: 'Retry',
      onClick: () => void page.actions.retry([post]),
      ...(isPaused ? { disabledReason: PAUSED } : {}),
    },
    { label: 'Schedule', onClick: () => void page.ask('schedule', [post]) },
    { label: 'Back to Ready', onClick: () => void page.actions.toReady([post.id]) },
    remove,
  ];
}
