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
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import type { AgentRequestRow, AgentRequestStatus, PostRow } from '@isekai/shared/api';
import { useSearchParams } from 'react-router-dom';
import { ErrorState } from '@/components/ErrorState';
import { ConfirmPublic } from '@/components/shared/ConfirmPublic';
import { EmptyState } from '@/components/shared/EmptyState';
import { ListSkeleton } from '@/components/shared/ListSkeleton';
import { notify } from '@/components/shared/notify';
import { PageHeader } from '@/components/shared/PageHeader';
import { PostPicture } from '@/components/shared/PostPicture';
import { TimeText } from '@/components/shared/TimeText';
import { Button } from '@/components/ui/button';
import { useCounts } from '@/hooks/useCounts';
import { agentRequests } from '@/lib/api/agents';
import { livePolling } from '@/lib/query-client';
import { cn } from '@/lib/utils';
import { refreshPosts, requestKeys } from '@/lib/query-keys';
import { errorText } from '@/lib/request';
import { useAccount } from '@/stores/session';

/** As many pictures as are shown before "and 20 more" */
const SHOWN = 8;
const SHOWN_DECIDED = 5;

const OUTCOMES: Record<Exclude<AgentRequestStatus, 'waiting'>, string> = {
  done: 'Approved',
  refused: 'Refused',
  expired: 'Expired without an answer',
  failed: 'Failed',
  cancelled: 'Withdrawn: the key was changed or revoked',
};

const countText = (count: number) => (count === 1 ? '1 post' : `${count} posts`);

/** Large while the artist has to judge them, small once it is decided. */
function Pictures({ posts, isSmall }: { posts: PostRow[]; isSmall: boolean }) {
  const [params, setParams] = useSearchParams();
  const [all, setAll] = useState(false);
  const open = (id: string) => {
    const next = new URLSearchParams(params);
    next.set('post', id);
    setParams(next);
  };
  const shown = isSmall ? SHOWN_DECIDED : SHOWN;
  return (
    <ul
      className={cn(
        'grid gap-2',
        isSmall
          ? 'grid-cols-[repeat(auto-fill,3.5rem)]'
          : 'grid-cols-3 sm:grid-cols-6 lg:grid-cols-8'
      )}
    >
      {(all ? posts : posts.slice(0, shown)).map((post) => (
        <li key={post.id} className="min-w-0">
          <button
            type="button"
            aria-label={post.title}
            onClick={() => open(post.id)}
            className="block w-full rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <PostPicture post={post} className="w-full rounded-md" />
            {!isSmall && (
              <span className="block truncate pt-1 text-xs text-muted-foreground">
                {post.title}
              </span>
            )}
          </button>
        </li>
      ))}
      {!all && posts.length > shown && (
        <li className={isSmall ? 'col-span-2 self-stretch' : undefined}>
          <Button
            variant="outline"
            className="h-full min-h-11 w-full px-2"
            onClick={() => setAll(true)}
          >
            and {posts.length - shown} more
          </Button>
        </li>
      )}
    </ul>
  );
}

function RequestCard({
  request,
  isPaused,
  onPublish,
  onRefuse,
  isBusy,
}: {
  request: AgentRequestRow;
  isPaused: boolean;
  onPublish(): void;
  onRefuse(): void;
  isBusy: boolean;
}) {
  const { username } = useAccount();
  const isWaiting = request.state === 'waiting';
  const count = countText(request.posts.length);
  return (
    <li className="space-y-3 rounded-lg border bg-card p-4">
      <div>
        <h3 className="text-sm font-semibold">
          {isWaiting
            ? `${request.agentName} wants to publish ${count} now`
            : `${request.agentName}: publish ${count}`}
        </h3>
        <p className="text-sm text-muted-foreground">
          {request.state === 'waiting' ? (
            <>
              Asked <TimeText at={request.createdAt} />. Expires <TimeText at={request.expiresAt} />
              .
            </>
          ) : (
            <>
              <span className={request.state === 'failed' ? 'text-destructive' : 'text-foreground'}>
                {OUTCOMES[request.state]}
              </span>
              {request.decidedBy &&
                (request.state === 'done' || request.state === 'refused') &&
                ` by ${request.decidedBy}`}
              {request.text && `: ${request.text}`}
              {'. Asked '}
              <TimeText at={request.createdAt} />
            </>
          )}
        </p>
      </div>
      <Pictures posts={request.posts} isSmall={!isWaiting} />
      {isWaiting && (
        <div className="flex flex-wrap items-center gap-2">
          <Button className="min-h-11 lg:min-h-9" disabled={isPaused || isBusy} onClick={onPublish}>
            Publish to {username}
          </Button>
          <Button
            variant="outline"
            className="min-h-11 lg:min-h-9"
            disabled={isBusy}
            onClick={onRefuse}
          >
            Refuse
          </Button>
          {isPaused && (
            <p className="text-sm text-amber-400">Posting is paused. Resume it to publish.</p>
          )}
        </div>
      )}
    </li>
  );
}

export default function RequestsPage() {
  const client = useQueryClient();
  const account = useAccount();
  const { data: counts } = useCounts();
  const { data, error, refetch, hasNextPage, fetchNextPage, isFetchingNextPage } = useInfiniteQuery(
    {
      queryKey: requestKeys.list,
      queryFn: ({ pageParam }) => agentRequests.list({ cursor: pageParam }),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (page) => page.next ?? undefined,
      ...livePolling,
    }
  );
  const [publishing, setPublishing] = useState<AgentRequestRow | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const requests = data?.pages.flatMap((page) => page.items) ?? [];
  const waiting = requests.filter(({ state }) => state === 'waiting');
  const decided = requests.filter(({ state }) => state !== 'waiting');

  const approve = async (request: AgentRequestRow) => {
    try {
      const result = await agentRequests.approve(request.id);
      if (result.state === 'failed') {
        notify(result.text ?? 'Publishing failed', { tone: 'error' });
      } else {
        notify(`Publishing ${countText(request.posts.length)} to ${account.username}`, {
          link: { to: '/posts/coming', label: 'See Coming up' },
        });
      }
    } finally {
      // Also after a refusal: someone else may have decided, or it may have expired
      await refreshPosts(client);
    }
  };
  const refuse = async (request: AgentRequestRow) => {
    setBusyId(request.id);
    try {
      await agentRequests.refuse(request.id);
      notify(`Refused. Nothing was published.`);
    } catch (reason) {
      notify(errorText(reason), { tone: 'error' });
    }
    await refreshPosts(client);
    setBusyId(null);
  };

  const list = (title: string, items: AgentRequestRow[]) =>
    items.length > 0 && (
      <section className="space-y-3">
        <h2 className="text-base font-semibold">{title}</h2>
        <ul className="space-y-3">
          {items.map((request) => (
            <RequestCard
              key={request.id}
              request={request}
              isPaused={Boolean(counts?.paused)}
              isBusy={busyId === request.id}
              onPublish={() => setPublishing(request)}
              onRefuse={() => void refuse(request)}
            />
          ))}
        </ul>
      </section>
    );

  return (
    <div className="space-y-6">
      <PageHeader title="Requests" count={waiting.length || undefined} />
      {!data ? (
        error ? (
          <ErrorState title="Requests could not be loaded" error={error} onRetry={refetch} />
        ) : (
          <ListSkeleton kind="rows" count={3} />
        )
      ) : requests.length === 0 ? (
        <EmptyState title="No agent has asked for anything." />
      ) : (
        <>
          {error && (
            <p role="status" className="text-sm text-amber-400">
              This could not be refreshed: {errorText(error)}
            </p>
          )}
          {list('Waiting for you', waiting)}
          {list('Decided', decided)}
          {hasNextPage && (
            <Button
              variant="outline"
              disabled={isFetchingNextPage}
              onClick={() => void fetchNextPage()}
            >
              Show older
            </Button>
          )}
        </>
      )}
      <ConfirmPublic
        open={publishing !== null}
        title={`Publish ${countText(publishing?.posts.length ?? 0)} now?`}
        account={account}
        posts={publishing?.posts ?? []}
        confirmLabel={`Publish to ${account.username}`}
        onConfirm={() => approve(publishing!)}
        onClose={() => setPublishing(null)}
      />
    </div>
  );
}
