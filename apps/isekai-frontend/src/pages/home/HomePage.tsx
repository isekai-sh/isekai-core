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
import type { ComingItem, Home, HomePart } from '@isekai/shared/api';
import { useAddImages } from '@/components/add/add-images';
import { ErrorState } from '@/components/ErrorState';
import { ListSkeleton } from '@/components/shared/ListSkeleton';
import { PageHeader } from '@/components/shared/PageHeader';
import { PostPicture } from '@/components/shared/PostPicture';
import { RefreshFailed } from '@/components/shared/RefreshFailed';
import { useSentence } from '@/components/shared/StateText';
import { TimeText } from '@/components/shared/TimeText';
import { Button } from '@/components/ui/button';
import { useCounts } from '@/hooks/useCounts';
import { usePostFromUrl } from '@/hooks/usePostFromUrl';
import { home } from '@/lib/api/home';
import { homeKeys } from '@/lib/query-keys';
import { ComingPostRow } from '@/pages/posts/coming/ComingPostRow';
import { PlanSomething } from '@/pages/posts/coming/ComingUpPage';
import { goingOut, postsOf, timeOf } from '@/pages/posts/coming/days';
import { LastsText } from '@/pages/posts/coming/LastsText';
import { RunRow } from '@/pages/posts/coming/RunRow';
import { useAccount } from '@/stores/session';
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
        Add images, keep the good ones, choose when they go out.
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
  const { lasts, wentOut, missing } = data;
  const comingUp = data.comingUp && goingOut(data.comingUp);
  const isHeld = Boolean(useCounts().data?.paused) || data.comingUp?.length !== comingUp?.length;
  // The banner above asks for it
  const needs = data.needsYou.filter(({ type }) => type !== 'reconnect');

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
      {needs.length > 0 && comingUp && <NextOut items={comingUp} />}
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
        {lasts && (
          <p className="mt-3 px-1">
            <LastsText lasts={lasts} />
          </p>
        )}
      </Block>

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
    </>
  );
}

/** The first thing to go out, above everything that needs somebody and may fill the screen. */
function NextOut({ items }: { items: ComingItem[] }) {
  const next = items.find((item) => item.type === 'post' || postsOf(item) > 0);
  if (!next) return null;
  const count = next.type === 'run' ? postsOf(next) : 1;
  const what =
    next.type === 'post'
      ? next.post.title
      : `${count === 1 ? '1 image' : `${count} images`} from ${next.automation.name}`;
  return (
    <p className="mb-4 [overflow-wrap:anywhere]">
      <span className="text-muted-foreground">Next to go out: </span>
      <Link to="/posts/coming" className="font-medium underline-offset-4 hover:underline">
        <TimeText at={timeOf(next)} />, {what}
      </Link>
    </p>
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
