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

import { postSentence } from '@isekai/shared/post-text';
import type { PostRow } from '@isekai/shared/api';
import { useNow } from '@/hooks/useNow';
import { useTakers } from '@/hooks/useTakers';
import { serverTimeZone } from '@/lib/timezone';
import { cn } from '@/lib/utils';

/** The sentence as text, for names that a screen reader reads. */
export function useSentence(post: PostRow): string {
  const now = useNow();
  const takenBy = useTakers(post.state === 'ready' && !post.privateCopy);
  return postSentence(post, { timeZone: serverTimeZone(), now, takenBy });
}

/** What happens, or happened, with a post: one sentence. */
export function StateText({ post }: { post: PostRow }) {
  const sentence = useSentence(post);
  return (
    <span
      className={cn(
        post.state === 'failed' && 'text-danger',
        sentence.startsWith('Late') && 'text-warning',
        sentence === 'Going out now' && 'text-info'
      )}
    >
      {sentence}
    </span>
  );
}
