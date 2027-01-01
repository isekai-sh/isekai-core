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

import { PostRowView } from '@/components/shared/PostRowView';
import { EmptyState } from '@/components/shared/EmptyState';
import { MoreMenu } from '@/components/shared/MoreMenu';
import { Button } from '@/components/ui/button';
import { useNow } from '@/hooks/useNow';
import { formatServerDate } from '@/lib/timezone';
import { PostPageList } from './PostPageList';
import { usePostPage, useSearchInTab } from './usePostPage';

/** "in 5 days", "in 3 hours" */
function timeLeft(until: string, now: Date): string {
  const hours = Math.max(1, Math.ceil((Date.parse(until) - now.getTime()) / (60 * 60_000)));
  if (hours < 48) return hours === 1 ? 'within an hour' : `in ${hours} hours`;
  return `in ${Math.round(hours / 24)} days`;
}

/** What was rejected. It can be brought back until the day shown. */
export default function TrashPage() {
  const q = useSearchInTab();
  const page = usePostPage({ tab: 'trash', ...(q ? { q } : {}) });
  const { list, selection, actions, settle } = page;
  const now = useNow();

  return (
    <>
      <h2 className="text-base font-semibold">Trash</h2>
      <p className="mb-2 text-sm text-muted-foreground">
        Rejected images. Restore puts one back where it came from.
      </p>
      <PostPageList
        page={page}
        kind="rows"
        empty={<EmptyState title={q ? `Nothing in Trash matches "${q}".` : 'Trash is empty.'} />}
        selectionActions={[
          {
            label: 'Restore',
            onClick: () => void actions.restore(page.chosenIds()).then((result) => settle(result)),
          },
          { label: 'Delete for good', danger: true, onClick: () => void page.ask('delete') },
        ]}
      >
        {list.posts.map((post) => (
          <div key={post.id} data-post={post.id}>
            <PostRowView
              post={post}
              note={
                post.trashUntil
                  ? `Deleted for good ${timeLeft(post.trashUntil, now)}, ${formatServerDate(post.trashUntil)}`
                  : 'In Trash'
              }
              selected={selection.has(post.id)}
              onOpen={() => page.openPost(post.id)}
              onToggle={(event) => selection.toggle(post.id, event)}
              actions={
                <>
                  <Button
                    variant="outline"
                    disabled={actions.isBusy}
                    aria-label={`Restore ${post.title}`}
                    onClick={() => void actions.restore([post.id])}
                  >
                    Restore
                  </Button>
                  <MoreMenu
                    label={`More for ${post.title}`}
                    items={[
                      {
                        label: 'Delete for good',
                        danger: true,
                        onClick: () => void page.ask('delete', [post]),
                      },
                    ]}
                  />
                </>
              }
            />
          </div>
        ))}
      </PostPageList>
    </>
  );
}
