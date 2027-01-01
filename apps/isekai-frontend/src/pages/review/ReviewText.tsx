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

import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { PostDetail, PostRow } from '@isekai/shared/api';
import { DescriptionField } from '@/components/fields/DescriptionField';
import { TagField } from '@/components/fields/TagField';
import { notify } from '@/components/shared/notify';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { posts } from '@/lib/api/posts';
import { postKeys } from '@/lib/query-keys';
import { ApiError, errorText } from '@/lib/request';

type Edits = Partial<Pick<PostDetail, 'title' | 'tags' | 'description'>>;

/** Text that could not be saved. It is there again when the image is. */
const unsaved = new Map<string, Edits>();

/** Saves only what was changed, so a text that was changed elsewhere meanwhile stays. */
async function send(id: string, edits: Edits, version: string): Promise<PostDetail> {
  try {
    return await posts.save(id, { ...edits, version });
  } catch (error) {
    const newer = error instanceof ApiError && error.code === 'changed' && error.body?.post;
    if (!newer) throw error;
    return posts.save(id, { ...edits, version: (newer as PostDetail).version });
  }
}

export interface ReviewTextHandle {
  /** Saves what was typed. False if that did not work; it stays in the fields then. */
  save(): Promise<boolean>;
}

interface ReviewTextProps {
  post: PostRow;
  onSaved(post: PostDetail): void;
  handle: Ref<ReviewTextHandle>;
}

/** Title, tags and description of an image. Saved on leaving a field and before Keep. */
export function ReviewText({ post, onSaved, handle }: ReviewTextProps) {
  const { id } = post;
  const client = useQueryClient();
  const detailQuery = {
    queryKey: postKeys.detail(id),
    queryFn: () => posts.get(id),
    staleTime: 30_000,
  };
  const { data: detail, error: loadError, refetch } = useQuery(detailQuery);
  const [edits, setEdits] = useState<Edits>(() => unsaved.get(id) ?? {});
  const [error, setError] = useState<string | null>(null);
  const [isSaved, setSaved] = useState(false);
  const typed = useRef(edits);
  const saving = useRef<Promise<boolean>>(Promise.resolve(true));
  const isOpen = useRef(true);

  const change = (next: Edits) => {
    typed.current = { ...typed.current, ...next };
    unsaved.set(id, typed.current);
    setEdits(typed.current);
    setSaved(false);
  };

  const saveNow = async (): Promise<boolean> => {
    const { title, ...rest } = typed.current;
    // An image always has a title, so an emptied one goes back to the saved one
    const sent: Edits = title?.trim() ? { ...rest, title: title.trim() } : rest;
    const done = (saved?: PostDetail) => {
      // What was typed since then stays
      const left = Object.fromEntries(
        Object.entries(typed.current).filter(([key, value]) => {
          const isSent = key === 'title' ? value === title : value === sent[key as keyof Edits];
          return !isSent;
        })
      );
      typed.current = left;
      if (Object.keys(left).length > 0) unsaved.set(id, left);
      else unsaved.delete(id);
      if (!isOpen.current) return;
      setEdits(left);
      setError(null);
      setSaved(saved !== undefined);
    };
    if (Object.keys(sent).length === 0) {
      done();
      return true;
    }
    try {
      const { version } = await client.ensureQueryData(detailQuery);
      const saved = await send(id, sent, version);
      client.setQueryData(detailQuery.queryKey, saved);
      done(saved);
      onSaved(saved);
      return true;
    } catch (reason) {
      const text = `The text was not saved. ${errorText(reason)}`;
      if (isOpen.current) setError(text);
      else notify(`${post.title}: ${text}`, { tone: 'error' });
      return false;
    }
  };
  /** One after another, as each needs the version that the one before left. */
  const save = () => {
    saving.current = saving.current.then(saveNow);
    return saving.current;
  };
  useImperativeHandle(handle, () => ({ save }));

  // Leaving the image with an arrow
  const last = useRef(save);
  last.current = save;
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
      if (Object.keys(typed.current).length > 0) void last.current();
    };
  }, []);

  const shown = { ...post, description: '', ...detail, ...edits };
  return (
    <div
      className="space-y-4"
      onBlur={({ currentTarget, target, relatedTarget }) => {
        const isInside = currentTarget.contains(relatedTarget);
        if (!isInside || target.matches('input, textarea')) void save();
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="review-title">Title</Label>
        <Input
          id="review-title"
          maxLength={50}
          value={shown.title}
          onChange={(event) => change({ title: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
          }}
        />
      </div>
      <div className="space-y-1.5">
        <p className="text-sm font-medium">Tags</p>
        <TagField suggestSaved value={shown.tags} onChange={(tags) => change({ tags })} />
      </div>
      <div className="space-y-1.5">
        <p className="text-sm font-medium">Description</p>
        {detail ? (
          <DescriptionField
            value={shown.description}
            onChange={(description) => change({ description })}
          />
        ) : loadError ? (
          <button
            type="button"
            className="text-sm underline"
            onClick={() => void refetch()}
          >{`It could not be loaded. Try again`}</button>
        ) : (
          <div className="h-28 rounded-md border border-input" aria-hidden="true" />
        )}
      </div>
      <p aria-live="polite" className="min-h-5 text-sm text-muted-foreground">
        {error ? <span role="alert">{error}</span> : isSaved ? 'Saved' : ''}
      </p>
    </div>
  );
}
