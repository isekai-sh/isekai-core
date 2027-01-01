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
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { PostDetail } from '@isekai/shared/api';
import { ErrorState } from '@/components/ErrorState';
import { DescriptionField } from '@/components/fields/DescriptionField';
import { FolderField } from '@/components/fields/FolderField';
import { TagField } from '@/components/fields/TagField';
import { ListSkeleton } from '@/components/shared/ListSkeleton';
import { notify } from '@/components/shared/notify';
import { PostPicture } from '@/components/shared/PostPicture';
import { StateText } from '@/components/shared/StateText';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { usePostFromUrl } from '@/hooks/usePostFromUrl';
import { posts } from '@/lib/api/posts';
import { postKeys, refreshPosts } from '@/lib/query-keys';
import { ApiError, errorText } from '@/lib/request';
import { MayBeLiveDialog } from './MayBeLiveDialog';
import { ScheduleWindow } from './ScheduleWindow';

/** The one place for a post. Opens over any page that has ?post= in its address. */
export function PostPanel() {
  const { postId, previousId, nextId, openPost, closePost } = usePostFromUrl();
  const { data, error, refetch } = useQuery({
    queryKey: postKeys.detail(postId ?? ''),
    queryFn: () => posts.get(postId!),
    enabled: postId !== null,
    staleTime: 0,
  });
  const isGone = error instanceof ApiError && error.status === 404;

  return (
    <Sheet open={postId !== null} onOpenChange={(open) => !open && closePost()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-none lg:w-[560px]">
        <SheetTitle className="pr-8 [overflow-wrap:anywhere]">{data?.title ?? 'Post'}</SheetTitle>
        <SheetDescription asChild>
          <div>{data && <StateText post={data} />}</div>
        </SheetDescription>
        <div className="my-3 flex gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!previousId}
            onClick={() => previousId && openPost(previousId)}
          >
            Previous
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!nextId}
            onClick={() => nextId && openPost(nextId)}
          >
            Next
          </Button>
        </div>
        {isGone ? (
          <p>This post was deleted.</p>
        ) : data ? (
          <PostForm key={data.id} post={data} />
        ) : error ? (
          <ErrorState title="This post could not be loaded" error={error} onRetry={refetch} />
        ) : (
          <ListSkeleton kind="rows" count={4} />
        )}
      </SheetContent>
    </Sheet>
  );
}

function PostForm({ post }: { post: PostDetail }) {
  const queryClient = useQueryClient();
  const [changes, setChanges] = useState<
    Partial<Pick<PostDetail, 'title' | 'tags' | 'description' | 'folderIds'>>
  >({});
  const [isScheduling, setScheduling] = useState(false);
  const [isAnswering, setAnswering] = useState(false);
  const shown = { ...post, ...changes };
  const isChanged = Object.keys(changes).length > 0;
  const change = (next: typeof changes) => setChanges((before) => ({ ...before, ...next }));

  const save = async (): Promise<boolean> => {
    if (!isChanged) return true;
    try {
      const saved = await posts.save(post.id, { ...changes, version: post.version });
      queryClient.setQueryData(postKeys.detail(post.id), saved);
      setChanges({});
      await refreshPosts(queryClient);
      return true;
    } catch (error) {
      notify(errorText(error), { tone: 'error' });
      return false;
    }
  };

  return (
    <div className="space-y-4">
      <PostPicture
        post={{ title: post.title, picture: post.largePicture ?? post.picture }}
        className="max-h-80 w-full rounded object-contain"
      />
      {post.canEdit ? (
        <>
          <Input
            aria-label="Title"
            maxLength={50}
            value={shown.title}
            onChange={(event) => change({ title: event.target.value })}
          />
          <TagField suggestSaved value={shown.tags} onChange={(tags) => change({ tags })} />
          <DescriptionField
            value={shown.description}
            onChange={(description) => change({ description })}
          />
          <FolderField value={shown.folderIds} onChange={(folderIds) => change({ folderIds })} />
        </>
      ) : (
        <p className="text-sm text-muted-foreground">{post.cannotEditReason}</p>
      )}
      <div className="flex flex-wrap gap-2">
        {post.problem?.fix === 'answer' ? (
          <Button onClick={() => setAnswering(true)}>Check</Button>
        ) : (
          post.canEdit &&
          ['ready', 'scheduled', 'failed'].includes(post.state) && (
            <Button onClick={() => void save().then((isSaved) => isSaved && setScheduling(true))}>
              {post.state === 'scheduled' ? 'Change time' : 'Schedule'}
            </Button>
          )
        )}
        {post.url && (
          <Button variant="outline" asChild>
            <a href={post.url} target="_blank" rel="noopener noreferrer">
              View on DeviantArt
            </a>
          </Button>
        )}
        {isChanged && (
          <>
            <Button variant="outline" onClick={() => void save()}>
              Save
            </Button>
            <Button variant="ghost" onClick={() => setChanges({})}>
              Cancel
            </Button>
          </>
        )}
      </div>
      {isScheduling && (
        <ScheduleWindow
          posts={[post]}
          mode={post.state === 'scheduled' ? 'change' : 'schedule'}
          onClose={() => setScheduling(false)}
        />
      )}
      {isAnswering && <MayBeLiveDialog post={post} onClose={() => setAnswering(false)} />}
    </div>
  );
}
