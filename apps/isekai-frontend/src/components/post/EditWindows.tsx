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

import { useState, type ReactNode } from 'react';
import type { EditInput, PostRow } from '@isekai/shared/api';
import { DescriptionField } from '@/components/fields/DescriptionField';
import { FolderField } from '@/components/fields/FolderField';
import { TagField } from '@/components/fields/TagField';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

type Changes = Omit<EditInput, 'ids'>;
export interface EditWindowProps {
  count: number;
  /** Those of them that are loaded */
  posts: PostRow[];
  isBusy: boolean;
  onSave(changes: Changes): void;
  onClose(): void;
}

const number = (count: number) =>
  count === 1 ? '1 post' : `${count.toLocaleString('en-US')} posts`;

function EditWindow({
  title,
  text,
  isBusy,
  disabled,
  saveLabel = 'Save',
  onSave,
  onClose,
  children,
}: {
  title: string;
  text: string;
  isBusy: boolean;
  disabled: boolean;
  saveLabel?: string;
  onSave(): void;
  onClose(): void;
  children: ReactNode;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && !isBusy && onClose()}>
      <DialogContent className="max-h-[100dvh] gap-5 overflow-y-auto sm:max-w-xl">
        <DialogHeader className="text-left">
          <DialogTitle className="pr-6">{title}</DialogTitle>
          <DialogDescription>{text}</DialogDescription>
        </DialogHeader>
        {children}
        <DialogFooter className="gap-2 sm:space-x-0">
          <Button variant="outline" disabled={isBusy} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={isBusy || disabled} onClick={onSave}>
            {saveLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const MAX_SUGGESTED = 30;

/** Adds and removes. It never replaces the tags, which differ from post to post. */
export function TagsWindow({ count, posts, isBusy, onSave, onClose }: EditWindowProps) {
  const [add, setAdd] = useState<string[]>([]);
  const [remove, setRemove] = useState<string[]>([]);
  const [typed, setTyped] = useState('');
  const removeTyped = () => {
    const tags = typed.split(',').map((tag) => tag.trim());
    setRemove([...new Set([...remove, ...tags.filter(Boolean)])]);
    setTyped('');
  };
  // A number for the loaded ones only would be wrong
  const isAllKnown = count <= posts.length;
  const uses = new Map<string, number>();
  for (const tag of posts.flatMap(({ tags }) => tags)) uses.set(tag, (uses.get(tag) ?? 0) + 1);
  const used = [...uses]
    .filter(([tag]) => !remove.includes(tag))
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_SUGGESTED);

  return (
    <EditWindow
      title={`Tags of ${number(count)}`}
      text="The other tags of each post stay as they are."
      isBusy={isBusy}
      disabled={add.length + remove.length === 0}
      onSave={() =>
        onSave({
          ...(add.length > 0 ? { addTags: add } : {}),
          ...(remove.length > 0 ? { removeTags: remove } : {}),
        })
      }
      onClose={onClose}
    >
      <div role="group" aria-labelledby="tags-add" className="space-y-2">
        <p id="tags-add" className="text-sm font-medium">
          Add
        </p>
        <TagField suggestSaved value={add} onChange={setAdd} />
      </div>
      <div role="group" aria-labelledby="tags-remove" className="space-y-2">
        <p id="tags-remove" className="text-sm font-medium">
          Remove
        </p>
        <div className="flex flex-wrap gap-2">
          {remove.map((tag) => (
            <button
              key={tag}
              type="button"
              aria-label={`Keep ${tag}`}
              onClick={() => setRemove(remove.filter((other) => other !== tag))}
              className="min-h-9 rounded border border-danger px-2 text-sm line-through hover:bg-secondary"
            >
              {tag}
            </button>
          ))}
          {used.map(([tag, times]) => (
            <button
              key={tag}
              type="button"
              aria-label={isAllKnown ? `Remove ${tag} from ${number(times)}` : `Remove ${tag}`}
              onClick={() => setRemove([...remove, tag])}
              className="min-h-9 rounded border border-input px-2 text-sm hover:bg-secondary"
            >
              {tag}
              {isAllKnown && (
                <span className="ml-1 tabular-nums text-muted-foreground">{times}</span>
              )}
            </button>
          ))}
        </div>
        {!isAllKnown && (
          <Input
            aria-label="Another tag to remove"
            placeholder="Another tag to remove"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            onBlur={removeTyped}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              removeTyped();
            }}
            className="w-56"
          />
        )}
      </div>
    </EditWindow>
  );
}

export function FolderWindow({ count, isBusy, onSave, onClose }: EditWindowProps) {
  const [folderIds, setFolderIds] = useState<string[]>([]);
  return (
    <EditWindow
      title={`Folder of ${number(count)}`}
      text="Takes the place of the folders they have now. They go there when they are published."
      isBusy={isBusy}
      disabled={folderIds.length === 0}
      onSave={() => onSave({ folderIds })}
      onClose={onClose}
    >
      <FolderField value={folderIds} onChange={setFolderIds} />
    </EditWindow>
  );
}

export function DescriptionWindow({ count, isBusy, onSave, onClose }: EditWindowProps) {
  const [description, setDescription] = useState('');
  return (
    <EditWindow
      title={`Description of ${number(count)}`}
      text="Takes the place of the description they have now."
      isBusy={isBusy}
      disabled={!description.trim()}
      onSave={() => onSave({ description })}
      onClose={onClose}
    >
      <DescriptionField value={description} onChange={setDescription} />
    </EditWindow>
  );
}
