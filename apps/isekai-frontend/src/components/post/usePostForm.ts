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
import { useQueryClient } from '@tanstack/react-query';
import type { PostDetail, PostText } from '@isekai/shared/api';
import { posts } from '@/lib/api/posts';
import { refreshAround, showChanged } from '@/lib/post-lists';
import { postKeys } from '@/lib/query-keys';
import { ApiError, errorText } from '@/lib/request';

export type TextChanges = Partial<PostText>;
type Field = keyof PostText;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const fieldsOf = (changes: TextChanges) => Object.keys(changes) as Field[];
const without = (values: TextChanges, gone: (field: Field) => boolean): TextChanges =>
  Object.fromEntries(Object.entries(values).filter(([field]) => !gone(field as Field)));

/**
 * The text of a post while it is edited. Only what was changed here is kept apart, so a refresh
 * shows in every other field and never in one that is being edited.
 */
export function usePostForm(post: PostDetail) {
  const client = useQueryClient();
  const [changes, setChanges] = useState<TextChanges>({});
  /** What the changed fields were when the editing began */
  const [base, setBase] = useState<TextChanges>({});
  const [isSaving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  /** Somebody else changed the same field */
  const [conflict, setConflict] = useState<PostDetail | null>(null);

  const shown = { ...post, ...changes };
  const isChanged = post.canEdit && fieldsOf(changes).length > 0;
  const titleError = shown.title.trim() ? null : 'Enter a title.';

  const change = (next: TextChanges) => {
    setChanges((before) =>
      without({ ...before, ...next }, (field) => same({ ...before, ...next }[field], post[field]))
    );
    setBase((before) => ({
      ...Object.fromEntries(fieldsOf(next).map((field) => [field, post[field]])),
      ...without(before, (field) => !(field in changes)),
    }));
    setFieldErrors((before) =>
      Object.fromEntries(Object.entries(before).filter(([field]) => !(field in next)))
    );
  };
  const reset = () => {
    setChanges({});
    setBase({});
    setError(null);
    setFieldErrors({});
    setConflict(null);
  };

  /** The saved post, or null if it was not saved. Then the text stays and the reason is shown. */
  const save = async (isSure = false): Promise<PostDetail | null> => {
    if (!isChanged) return post;
    if (titleError) return null;
    const sent = { ...changes, ...(changes.title ? { title: changes.title.trim() } : {}) };
    setSaving(true);
    setError(null);
    setFieldErrors({});
    setConflict(null);
    let current = post;
    try {
      for (let isLastTry = false; ; isLastTry = true) {
        if (!isSure && fieldsOf(sent).some((field) => !same(current[field], base[field]))) {
          setConflict(current);
          return null;
        }
        try {
          const saved = await posts.save(post.id, { ...sent, version: current.version });
          client.setQueryData(postKeys.detail(post.id), saved);
          showChanged(client, [saved]);
          // What was typed meanwhile stays a change
          setChanges((now) => without(now, (field) => same(now[field], changes[field])));
          setBase(sent);
          void refreshAround(client);
          return saved;
        } catch (reason) {
          const newer =
            reason instanceof ApiError && reason.code === 'changed' && reason.body?.post;
          if (!newer || isLastTry) throw reason;
          // Something else of the post changed, such as its time. That is no reason to ask.
          current = newer as PostDetail;
          client.setQueryData(postKeys.detail(post.id), current);
        }
      }
    } catch (reason) {
      if (reason instanceof ApiError) setFieldErrors(reason.fields);
      setError(errorText(reason));
      return null;
    } finally {
      setSaving(false);
    }
  };

  return {
    shown,
    change,
    isChanged,
    isSaving,
    titleError,
    error,
    fieldErrors,
    conflict,
    save,
    reset,
  };
}
export type PostForm = ReturnType<typeof usePostForm>;
