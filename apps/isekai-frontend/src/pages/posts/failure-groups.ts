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

import type { PostProblem, PostRow } from '@isekai/shared/api';

export interface FailureGroup {
  key: string;
  problem: PostProblem | null;
  /** Failed, newest first */
  failed: PostRow[];
  /** Tried again from here, without a result yet */
  sent: PostRow[];
}

const timeOf = ({ problem }: { problem: PostProblem | null }) => problem?.at ?? '';

/**
 * One group for each cause, the newest first. A post that is tried again stays in its group until
 * it is live or has failed again.
 */
export function byCause(
  failed: PostRow[],
  sent: { post: PostRow; problem: PostProblem | null }[]
): FailureGroup[] {
  const groups = new Map<string, FailureGroup>();
  const groupOf = (problem: PostProblem | null) => {
    // The same cause can need another answer for one of its posts
    const key = problem ? `${problem.group}:${problem.fix}:${problem.field ?? ''}` : '';
    if (!groups.has(key)) groups.set(key, { key, problem, failed: [], sent: [] });
    return groups.get(key)!;
  };
  for (const post of failed) groupOf(post.problem).failed.push(post);
  const listed = new Set(failed.map(({ id }) => id));
  for (const { post, problem } of sent) {
    if (problem && !listed.has(post.id)) groupOf(problem).sent.push(post);
  }
  return [...groups.values()].sort((a, b) => timeOf(b).localeCompare(timeOf(a)));
}
