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
import { serverTimeZone } from '@/lib/timezone';

/** What happens, or happened, with a post: one sentence. */
export function StateText({ post }: { post: PostRow }) {
  const now = useNow();
  return <span>{postSentence(post, { timeZone: serverTimeZone(), now })}</span>;
}
