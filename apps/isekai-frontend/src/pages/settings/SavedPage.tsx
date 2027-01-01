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

import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Template, TemplateType } from '@isekai/shared';
import { Link } from 'react-router-dom';
import { ErrorState } from '@/components/ErrorState';
import { savedTextOf } from '@/components/fields/SavedMenu';
import { TagField } from '@/components/fields/TagField';
import { ListSkeleton } from '@/components/shared/ListSkeleton';
import { notify } from '@/components/shared/notify';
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
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { templates } from '@/lib/api/saved';
import { savedTextKeys } from '@/lib/query-keys';
import { errorText } from '@/lib/request';
import { Section } from './Section';

const KINDS = {
  tag: {
    title: 'Saved tags',
    one: 'saved tags',
    key: savedTextKeys.tags,
    text: 'Sets of tags to add to posts in one go.',
  },
  description: {
    title: 'Saved descriptions',
    one: 'saved description',
    key: savedTextKeys.descriptions,
    text: 'Texts you use again and again.',
  },
} as const;
type Kind = keyof typeof KINDS;

function EditDialog({
  kind,
  saved,
  onClose,
}: {
  kind: Kind;
  saved: Template | null;
  onClose(): void;
}) {
  const client = useQueryClient();
  const [name, setName] = useState(saved?.name ?? '');
  const [tags, setTags] = useState(saved && 'tags' in saved.content ? saved.content.tags : []);
  const [text, setText] = useState(saved && 'text' in saved.content ? saved.content.text : '');
  const content = kind === 'tag' ? { tags } : { text: text.trim() };
  const isComplete =
    Boolean(name.trim()) && (kind === 'tag' ? tags.length > 0 : Boolean(text.trim()));

  const save = useMutation({
    mutationFn: () =>
      saved
        ? templates.update(saved.id, { name: name.trim(), content })
        : templates.create({ type: kind as TemplateType, name: name.trim(), content }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: savedTextKeys.all });
      onClose();
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (isComplete) save.mutate();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {saved ? 'Edit' : 'New'} {KINDS[kind].one}
          </DialogTitle>
          <DialogDescription>{KINDS[kind].text}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="saved-name">Name</Label>
            <Input
              id="saved-name"
              value={name}
              maxLength={100}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          {kind === 'tag' ? (
            <div className="space-y-2">
              <p className="text-sm font-medium">Tags</p>
              <TagField value={tags} onChange={setTags} />
            </div>
          ) : (
            <div className="space-y-2">
              <Label htmlFor="saved-text">Text</Label>
              <Textarea
                id="saved-text"
                rows={6}
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            </div>
          )}
          {save.isError && (
            <p role="alert" className="text-sm text-destructive">
              {errorText(save.error)}
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!isComplete || save.isPending}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SavedList({ kind }: { kind: Kind }) {
  const client = useQueryClient();
  const { title, one, key, text } = KINDS[kind];
  const { data, error, refetch } = useQuery({ queryKey: key, queryFn: () => templates.list(kind) });
  const [editing, setEditing] = useState<Template | 'new' | null>(null);
  const refresh = () => client.invalidateQueries({ queryKey: savedTextKeys.all });

  // No question first: the text is kept, and Undo puts it back
  const remove = useMutation({
    mutationFn: (saved: Template) => templates.delete(saved.id),
    onSuccess: async (_, saved) => {
      await refresh();
      notify(`Deleted "${saved.name}"`, {
        undo: async () => {
          await templates.create({ type: saved.type, name: saved.name, content: saved.content });
          await refresh();
        },
      });
    },
    onError: (reason) => notify(errorText(reason), { tone: 'error' }),
  });

  return (
    <Section
      title={title}
      text={text}
      action={
        <Button variant="outline" className="min-h-11 lg:min-h-9" onClick={() => setEditing('new')}>
          New {one}
        </Button>
      }
    >
      {!data ? (
        error ? (
          <ErrorState title={`${title} could not be loaded`} error={error} onRetry={refetch} />
        ) : (
          <ListSkeleton kind="rows" count={2} />
        )
      ) : data.templates.length === 0 ? (
        <p className="text-sm text-muted-foreground">No {title.toLowerCase()} yet.</p>
      ) : (
        <ul aria-label={title} className="divide-y">
          {data.templates.map((saved) => (
            <li
              key={saved.id}
              className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0"
            >
              <div className="min-w-0 flex-1 basis-48">
                <p className="break-words text-sm font-medium">{saved.name}</p>
                <p className="line-clamp-2 break-words text-sm text-muted-foreground">
                  {savedTextOf(saved)}
                </p>
              </div>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="min-h-11 lg:min-h-9"
                  aria-label={`Edit ${saved.name}`}
                  onClick={() => setEditing(saved)}
                >
                  Edit
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="min-h-11 lg:min-h-9"
                  aria-label={`Delete ${saved.name}`}
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(saved)}
                >
                  Delete
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <EditDialog
          kind={kind}
          saved={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </Section>
  );
}

/** Text to use again. Saved prices belong to Sales. */
export default function SavedPage() {
  return (
    <>
      <SavedList kind="tag" />
      <SavedList kind="description" />
      <p className="text-sm text-muted-foreground">
        Saved prices are in{' '}
        <Link to="/sales?prices=1" className="underline">
          Sales
        </Link>
        .
      </p>
    </>
  );
}
