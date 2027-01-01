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
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { deviations, type BatchOutcome } from '@/lib/api';
import { toast } from '@/hooks/use-toast';
import type { Deviation } from '@isekai/shared';

export type FailedAction =
  | { type: 'retry' | 'draft' | 'delete'; posts: Deviation[] }
  | { type: 'schedule'; posts: Deviation[]; scheduledAt: string };

export interface RefusedPost {
  id: string;
  title: string;
  reason: string;
}

export const countDeviations = (count: number) => `${count} deviation${count === 1 ? '' : 's'}`;

const DONE: Record<FailedAction['type'], { title: string; description: string }> = {
  retry: { title: 'Publishing', description: 'will be published now' },
  schedule: { title: 'Scheduled', description: 'scheduled' },
  draft: { title: 'Back to draft', description: 'moved back to drafts' },
  delete: { title: 'Deleted', description: 'deleted' },
};

export function errorText(error: unknown): string {
  // The limiter answers without a message
  const { status, message } = error as { status?: number; message?: string };
  if (status === 429) return 'Too many requests. Wait a few minutes and try again.';
  return message || 'Request failed';
}

function runForOne(action: FailedAction, post: Deviation): Promise<unknown> {
  switch (action.type) {
    case 'retry':
      return deviations.publishNow(post.id);
    case 'schedule':
      return deviations.schedule(post.id, action.scheduledAt);
    case 'draft':
      return deviations.returnToDraft(post.id);
    case 'delete':
      return deviations.delete(post.id, { mayBeLive: post.mayBeLive === true });
  }
}

function runForMany(action: FailedAction, ids: string[]): Promise<BatchOutcome> {
  switch (action.type) {
    case 'retry':
      return deviations.batchPublishNow(ids);
    case 'schedule':
      return deviations.batchSchedule(ids, action.scheduledAt);
    case 'draft':
      return deviations.batchReturnToDraft(ids);
    case 'delete':
      return deviations.batchDelete(ids);
  }
}

/** The actions of the Failed page. Every post that was refused is kept, with the reason. */
export function useFailedActions(onDone: (refused: RefusedPost[]) => void) {
  const queryClient = useQueryClient();
  const [refused, setRefused] = useState<RefusedPost[]>([]);

  // Also after an error: the post may have changed, which is why it was refused
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['deviations'] }),
      queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
    ]);

  const mutation = useMutation({
    mutationFn: async (action: FailedAction): Promise<RefusedPost[]> => {
      const { posts } = action;
      if (posts.length === 1) {
        const [post] = posts;
        try {
          await runForOne(action, post);
          return [];
        } catch (error) {
          return [{ id: post.id, title: post.title, reason: errorText(error) }];
        }
      }
      const { errors = [] } = await runForMany(
        action,
        posts.map((post) => post.id)
      );
      return errors.map(({ id, error }) => ({
        id,
        title: posts.find((post) => post.id === id)?.title ?? 'A deviation',
        reason: error,
      }));
    },
    onMutate: () => setRefused([]),
    onSuccess: (refusedPosts, { type, posts }) => {
      setRefused(refusedPosts);
      onDone(refusedPosts);
      const count = posts.length - refusedPosts.length;
      if (count > 0) {
        const { title, description } = DONE[type];
        toast({ title, description: `${countDeviations(count)} ${description}` });
      }
    },
    onError: (error) =>
      toast({ title: 'Error', description: errorText(error), variant: 'destructive' }),
    onSettled: refresh,
  });

  return {
    run: mutation.mutate,
    isRunning: mutation.isPending,
    refused,
    clearRefused: () => setRefused([]),
    refresh,
  };
}
