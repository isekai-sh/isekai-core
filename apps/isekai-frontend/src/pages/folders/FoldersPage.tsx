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
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical, Plus } from 'lucide-react';
import type { DeviantArtGalleryFolder } from '@isekai/shared';
import { ErrorState } from '@/components/ErrorState';
import { DeleteFolderDialog } from '@/components/galleries/DeleteFolderDialog';
import { FolderDialog } from '@/components/galleries/FolderDialog';
import { MoveFolderDialog } from '@/components/galleries/MoveFolderDialog';
import { useFolders } from '@/components/galleries/useFolders';
import { EmptyState } from '@/components/shared/EmptyState';
import { ListSkeleton } from '@/components/shared/ListSkeleton';
import { MoreMenu, type MenuItem } from '@/components/shared/MoreMenu';
import { notify } from '@/components/shared/notify';
import { PageHeader } from '@/components/shared/PageHeader';
import { PostPicture } from '@/components/shared/PostPicture';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { galleries } from '@/lib/api/folders';
import { galleryFolderKeys } from '@/lib/query-keys';
import { errorText } from '@/lib/request';
import { cn } from '@/lib/utils';

type Sort = 'custom' | 'asc' | 'desc';
const SORT_WORDS = { asc: 'A to Z', desc: 'Z to A' } as const;

const byName = (folders: DeviantArtGalleryFolder[], sort: Sort) =>
  sort === 'custom'
    ? folders
    : [...folders].sort((a, b) => a.name.localeCompare(b.name) * (sort === 'asc' ? 1 : -1));

export default function FoldersPage() {
  const client = useQueryClient();
  const { data, error, isError, isPending, refetch } = useFolders();
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<Sort>('custom');
  const [asked, setAsked] = useState(false);
  const [editing, setEditing] = useState<DeviantArtGalleryFolder | 'new' | null>(null);
  const [moving, setMoving] = useState<DeviantArtGalleryFolder | null>(null);
  const [deleting, setDeleting] = useState<DeviantArtGalleryFolder | null>(null);

  const order = useMutation({
    mutationFn: galleries.reorder,
    onMutate: async (ids) => {
      await client.cancelQueries({ queryKey: galleryFolderKeys.list });
      const before = client.getQueryData<DeviantArtGalleryFolder[]>(galleryFolderKeys.list);
      // Shown at once; taken back if DeviantArt refuses
      client.setQueryData<DeviantArtGalleryFolder[]>(galleryFolderKeys.list, (folders) =>
        ids.flatMap((id) => folders?.find((folder) => folder.folderid === id) ?? [])
      );
      return { before };
    },
    onSuccess: () => notify('The new order is on DeviantArt.'),
    onError: (cause, _ids, context) => {
      client.setQueryData(galleryFolderKeys.list, context?.before);
      notify(errorText(cause), { tone: 'error' });
    },
    // Also after a failure: a part of the order may have been saved
    onSettled: () => client.invalidateQueries({ queryKey: galleryFolderKeys.list }),
  });

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const folders = data ?? [];
  const words = search.trim().toLowerCase();
  const shown = byName(folders, sort).filter((folder) => folder.name.toLowerCase().includes(words));
  const canDrag = sort === 'custom' && !words && !order.isPending && folders.length > 1;
  const ids = folders.map((folder) => folder.folderid);

  const move = (from: number, to: number) => {
    if (from !== to && from >= 0 && to >= 0) order.mutate(arrayMove(ids, from, to));
  };
  // Only the drop counts. Nothing is moved while dragging, so the start is still known (M15).
  const drop = ({ active, over }: DragEndEvent) => {
    if (over) move(ids.indexOf(String(active.id)), ids.indexOf(String(over.id)));
  };

  const menu = (folder: DeviantArtGalleryFolder): MenuItem[] => {
    const index = ids.indexOf(folder.folderid);
    const why = order.isPending ? 'The order is being saved' : undefined;
    return [
      { label: 'Edit', onClick: () => setEditing(folder) },
      // Also while searching, which is how one finds a folder among many
      ...(ids.length > 1
        ? [{ label: 'Move', onClick: () => setMoving(folder), disabledReason: why }]
        : []),
      ...(index > 0
        ? [{ label: 'Move to the top', onClick: () => move(index, 0), disabledReason: why }]
        : []),
      ...(index < ids.length - 1
        ? [
            {
              label: 'Move to the end',
              onClick: () => move(index, ids.length - 1),
              disabledReason: why,
            },
          ]
        : []),
      { label: 'Delete', onClick: () => setDeleting(folder), danger: true },
    ];
  };

  const newFolder = (
    <Button onClick={() => setEditing('new')}>
      <Plus /> New folder
    </Button>
  );

  return (
    <div>
      <PageHeader
        title="Folders"
        count={data?.length || undefined}
        search={
          folders.length > 0
            ? { value: search, onChange: setSearch, placeholder: 'Search folders' }
            : undefined
        }
        // Without folders the button is in the middle of the page
        action={data && folders.length === 0 ? undefined : newFolder}
      />

      {isPending ? (
        <ListSkeleton kind="grid" />
      ) : !data ? (
        <ErrorState title="Folders could not be loaded" error={error} onRetry={refetch} />
      ) : folders.length === 0 ? (
        <EmptyState
          title="No folders yet."
          text="Folders group your posts on DeviantArt. Choose one on a post, and it goes there when it is published."
          action={newFolder}
        />
      ) : (
        <>
          {isError && (
            <p role="alert" className="mb-3 text-sm text-warning">
              Not up to date: {errorText(error)}{' '}
              <button type="button" className="underline" onClick={() => void refetch()}>
                Retry
              </button>
            </p>
          )}
          <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
            <label className="flex items-center gap-2">
              Show
              <select
                value={sort}
                onChange={(event) => setSort(event.target.value as Sort)}
                className="h-11 rounded-md border border-input bg-background px-2 sm:h-9"
              >
                <option value="custom">My order</option>
                <option value="asc">A to Z</option>
                <option value="desc">Z to A</option>
              </select>
            </label>
            {sort !== 'custom' && (
              <Button variant="outline" disabled={order.isPending} onClick={() => setAsked(true)}>
                Use this order on DeviantArt
              </Button>
            )}
            <p aria-live="polite" className="text-muted-foreground">
              {order.isPending
                ? 'Saving the order on DeviantArt…'
                : sort !== 'custom'
                  ? 'Only this view is sorted.'
                  : words
                    ? 'Move a folder with its menu.'
                    : folders.length > 1
                      ? 'Drag a folder by its handle, or use its menu, to change the order on DeviantArt.'
                      : ''}
            </p>
          </div>
          {shown.length === 0 ? (
            <EmptyState title={`No folder matches “${search.trim()}”.`} />
          ) : (
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={drop}>
              <SortableContext
                items={shown.map((folder) => folder.folderid)}
                strategy={rectSortingStrategy}
              >
                <ul className="sm:grid sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 xl:grid-cols-6">
                  {shown.map((folder) => (
                    <FolderItem
                      key={folder.folderid}
                      folder={folder}
                      canDrag={canDrag}
                      menu={menu(folder)}
                    />
                  ))}
                </ul>
              </SortableContext>
            </DndContext>
          )}
        </>
      )}

      {editing && (
        <FolderDialog
          folder={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
        />
      )}
      {moving && (
        <MoveFolderDialog
          folder={moving}
          folders={folders}
          onMove={(to) => move(ids.indexOf(moving.folderid), to)}
          onClose={() => setMoving(null)}
        />
      )}
      {deleting && <DeleteFolderDialog folder={deleting} onClose={() => setDeleting(null)} />}
      <AlertDialog open={asked} onOpenChange={setAsked}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Put your folders on DeviantArt in {sort === 'custom' ? '' : SORT_WORDS[sort]} order?
            </AlertDialogTitle>
            <AlertDialogDescription>
              The order your visitors see now is replaced and cannot be brought back. With many
              folders this takes a minute or two.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                order.mutate(byName(folders, sort).map((folder) => folder.folderid));
                setSort('custom');
              }}
            >
              Change the order
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** A row on a phone, a tile from 640 px on. */
function FolderItem({
  folder,
  canDrag,
  menu,
}: {
  folder: DeviantArtGalleryFolder;
  canDrag: boolean;
  menu: MenuItem[];
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: folder.folderid,
    disabled: !canDrag,
  });
  const picture = folder.thumb?.preview?.src ?? null;

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        'relative flex min-w-0 items-center gap-2 border-b py-2 sm:flex-col sm:items-stretch sm:rounded-lg sm:border sm:p-2',
        isDragging && 'z-10 opacity-60'
      )}
    >
      <Link
        to={`/folders/${folder.folderid}`}
        className="flex min-w-0 flex-1 items-center gap-3 sm:flex-col sm:items-stretch sm:gap-2"
      >
        <PostPicture
          post={{ title: folder.name, picture }}
          className="h-14 w-14 shrink-0 rounded sm:h-auto sm:w-full"
        />
        <span className="min-w-0 text-sm">
          <span className="block truncate font-medium">{folder.name}</span>
          {folder.size !== undefined && (
            <span className="block text-muted-foreground">
              {folder.size} {folder.size === 1 ? 'post' : 'posts'}
            </span>
          )}
        </span>
      </Link>
      {/* On a tile they sit on the corner of the picture, so that the tile stays short */}
      <div className="flex shrink-0 items-center sm:absolute sm:right-3 sm:top-3 sm:rounded-md sm:bg-popover">
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label={`Move ${folder.name}`}
          aria-disabled={!canDrag}
          className={cn(
            'flex h-11 w-11 touch-none items-center justify-center rounded-md text-muted-foreground',
            canDrag ? 'cursor-grab hover:bg-accent' : 'invisible'
          )}
        >
          <GripVertical className="h-4 w-4" aria-hidden="true" />
        </button>
        <MoreMenu items={menu} label={`Actions for ${folder.name}`} />
      </div>
    </li>
  );
}
