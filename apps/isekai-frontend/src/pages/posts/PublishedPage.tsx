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

import { ExternalLink } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { PostRow } from '@isekai/shared/api';
import { dayText } from '@isekai/shared/post-text';
import { PostBy } from '@/components/post/PostBy';
import { EmptyState } from '@/components/shared/EmptyState';
import { PostRowView } from '@/components/shared/PostRowView';
import { TimeText } from '@/components/shared/TimeText';
import { Button } from '@/components/ui/button';
import { useNow } from '@/hooks/useNow';
import { fromInputValues, serverTimeZone } from '@/lib/timezone';
import { cn } from '@/lib/utils';
import { byDay } from './days';
import { PostPageList } from './PostPageList';
import { usePostPage, useSearchInTab } from './usePostPage';

const SALE_TEXT = {
  waiting: 'In Sales, waiting to be listed',
  listing: 'In Sales, listing now',
  listed: 'For sale',
  failed: 'In Sales, could not be listed',
} as const satisfies Record<NonNullable<PostRow['inSales']>, string>;

/** What went out, by day. Chosen posts can be put up for sale. */
export default function PublishedPage() {
  const q = useSearchInTab();
  const page = usePostPage({ tab: 'published', ...(q ? { q } : {}) }, ({ inSales }) => !inSales);
  const { list, selection } = page;
  const now = useNow();

  return (
    <PostPageList
      page={page}
      kind="rows"
      empty={
        q ? (
          <EmptyState title={`Nothing published matches "${q}".`} />
        ) : (
          <EmptyState
            title="Nothing was published yet."
            action={
              <Button asChild>
                <Link to="/posts/ready">Schedule posts</Link>
              </Button>
            }
          />
        )
      }
      selectionActions={[{ label: 'Put up for sale', onClick: () => void page.ask('sell') }]}
    >
      {byDay(list.posts, ({ publishedAt }) => publishedAt).map(({ day, posts }) => (
        <section key={day} aria-label={day ? undefined : 'Unknown day'} className="mb-6">
          <h2 className="border-b pb-2 text-base font-semibold">
            {day ? dayText(fromInputValues(day, '12:00'), serverTimeZone(), now) : 'Day not known'}
          </h2>
          {posts.map((post) => (
            // In line with the rows that have a checkbox
            <div key={post.id} data-post={post.id} className={cn(post.inSales && 'pl-10')}>
              <PostRowView
                post={post}
                time={post.publishedAt && <TimeText at={post.publishedAt} form="clock" />}
                note={
                  <>
                    <PostBy post={post} />
                    {post.inSales && <span className="block">{SALE_TEXT[post.inSales]}</span>}
                  </>
                }
                selected={selection.has(post.id)}
                onOpen={() => page.openPost(post.id)}
                onToggle={post.inSales ? undefined : (event) => selection.toggle(post.id, event)}
                actions={
                  post.url && (
                    <Button variant="ghost" size="icon" asChild>
                      <a
                        href={post.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`${post.title} on DeviantArt`}
                      >
                        <ExternalLink />
                      </a>
                    </Button>
                  )
                }
              />
            </div>
          ))}
        </section>
      ))}
    </PostPageList>
  );
}
