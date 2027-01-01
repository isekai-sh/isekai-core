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
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ChevronLeft } from 'lucide-react';
import { ErrorState } from '@/components/ErrorState';
import { DeleteFolderDialog } from '@/components/galleries/DeleteFolderDialog';
import { FolderDialog } from '@/components/galleries/FolderDialog';
import { useFolders } from '@/components/galleries/useFolders';
import { LoadMore } from '@/components/LoadMore';
import { EmptyState } from '@/components/shared/EmptyState';
import { ListSkeleton } from '@/components/shared/ListSkeleton';
import { PageHeader } from '@/components/shared/PageHeader';
import { PostPicture } from '@/components/shared/PostPicture';
import { Button } from '@/components/ui/button';
import { galleries } from '@/lib/api/folders';
import { galleryFolderKeys } from '@/lib/query-keys';
import { errorText } from '@/lib/request';

const GRID = 'grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6';

/** The posts of one folder, newest first. */
export default function FolderPage() {
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const folders = useFolders();
  const contents = useInfiniteQuery({
    queryKey: galleryFolderKeys.posts(id),
    queryFn: ({ pageParam }) => galleries.posts(id, pageParam),
    initialPageParam: 0,
    getNextPageParam: (page) => (page.hasMore ? page.nextOffset : undefined),
  });
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const folder = folders.data?.find((candidate) => candidate.folderid === id);
  // DeviantArt can send a post again on the next page when one was added in between
  const posts = [
    ...new Map(
      contents.data?.pages.flatMap((page) => page.results).map((post) => [post.deviationid, post])
    ).values(),
  ];

  const back = (
    <Link
      to="/folders"
      className="mb-2 inline-flex min-h-9 items-center text-sm text-muted-foreground"
    >
      <ChevronLeft className="h-4 w-4" aria-hidden="true" /> All folders
    </Link>
  );

  if (folders.data && !folder) {
    return (
      <div>
        {back}
        <EmptyState
          title="Folder not found"
          text="It may have been deleted on DeviantArt."
          action={
            <Button asChild variant="outline">
              <Link to="/folders">All folders</Link>
            </Button>
          }
        />
      </div>
    );
  }
  const failure = folders.data ? contents.error : folders.error;
  const isLoaded = folder !== undefined && contents.data !== undefined;

  return (
    <div>
      {back}
      {folder && (
        <PageHeader
          title={folder.name}
          count={folder.size}
          more={[
            { label: 'Edit folder', onClick: () => setEditing(true) },
            { label: 'Delete folder', onClick: () => setDeleting(true), danger: true },
          ]}
        />
      )}
      {folder?.description && (
        <p className="mb-4 max-w-2xl whitespace-pre-line text-sm text-muted-foreground [overflow-wrap:anywhere]">
          {folder.description}
        </p>
      )}

      {!isLoaded ? (
        failure ? (
          <ErrorState
            title="This folder could not be loaded"
            error={failure}
            onRetry={() => Promise.all([folders.refetch(), contents.refetch()])}
          />
        ) : (
          <ListSkeleton kind="grid" />
        )
      ) : posts.length === 0 ? (
        <EmptyState
          title="This folder is empty."
          text="Choose it on a post, and the post goes here when it is published."
        />
      ) : (
        <>
          {contents.isError && !contents.isFetchNextPageError && (
            <p role="alert" className="mb-3 text-sm text-warning">
              Not up to date: {errorText(contents.error)}
            </p>
          )}
          <ul className={GRID}>
            {posts.map((post) => (
              <li key={post.deviationid} className="min-w-0">
                <a href={post.url} target="_blank" rel="noopener noreferrer" className="block">
                  <PostPicture
                    post={{
                      title: post.title ?? 'Untitled',
                      picture: post.preview?.src ?? post.thumbs?.at(-1)?.src ?? null,
                    }}
                    className="w-full rounded-lg"
                  />
                  <span className="mt-1 block truncate text-sm">{post.title ?? 'Untitled'}</span>
                  {post.is_mature && <span className="text-xs text-muted-foreground">Mature</span>}
                  <span className="sr-only">Opens on DeviantArt</span>
                </a>
              </li>
            ))}
          </ul>
          <LoadMore {...contents} />
        </>
      )}

      {editing && folder && <FolderDialog folder={folder} onClose={() => setEditing(false)} />}
      {deleting && folder && (
        <DeleteFolderDialog
          folder={folder}
          onClose={() => setDeleting(false)}
          onDeleted={() => navigate('/folders', { replace: true })}
        />
      )}
    </div>
  );
}
