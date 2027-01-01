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
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Pause } from 'lucide-react';
import { useCounts } from '@/hooks/useCounts';
import { Button } from '@/components/ui/button';
import { pause } from '@/lib/api/home';
import { pauseKeys, refreshPosts } from '@/lib/query-keys';
import { formatServerDateTime } from '@/lib/timezone';
import { useAccount } from '@/stores/session';
import { ConfirmPublic } from './ConfirmPublic';
import { notify } from './notify';

/** On every page while posting is paused. */
export function PauseBanner() {
  const { data: counts } = useCounts();
  const [isAsking, setAsking] = useState(false);
  const paused = counts?.paused;
  if (!paused) return null;

  return (
    <div role="status" className="border-b border-warning/40 bg-warning/10">
      <div className="mx-auto flex max-w-[1200px] items-center gap-3 px-4 py-2 lg:px-6">
        <Pause aria-hidden="true" className="h-4 w-4 shrink-0 text-warning" />
        <p className="mr-auto">
          {paused.until
            ? `Posting is paused until ${formatServerDateTime(paused.until)}.`
            : 'Posting is paused until you resume it.'}
        </p>
        <Button size="sm" variant="outline" onClick={() => setAsking(true)}>
          Resume now
        </Button>
      </div>
      {isAsking && <ResumeQuestion onClose={() => setAsking(false)} />}
    </div>
  );
}

const posts = (count: number) => (count === 1 ? '1 post goes out' : `${count} posts go out`);

function ResumeQuestion({ onClose }: { onClose(): void }) {
  const account = useAccount();
  const queryClient = useQueryClient();
  // The times of the pause itself are those after its end. These are the times after a resume now.
  const { data, error } = useQuery({
    queryKey: pauseKeys.preview(null),
    queryFn: () => pause.preview(null),
    staleTime: 0,
  });

  const resume = async () => {
    const { moved } = await pause.resume();
    await refreshPosts(queryClient);
    const first = moved.map(({ at }) => at).sort()[0];
    notify(
      first
        ? `Posting goes on. ${posts(moved.length)}, the first ${formatServerDateTime(first)}.`
        : 'Posting goes on.',
      { link: { to: '/posts/coming', label: 'Show' } }
    );
  };

  const text = data
    ? data.waiting > 0 && data.firstAt
      ? `${posts(data.waiting)} from ${formatServerDateTime(data.firstAt)}${
          data.waiting > 1 && data.lastAt ? `, the last ${formatServerDateTime(data.lastAt)}` : ''
        }. Automations go on with their next time.`
      : 'No post is waiting. Automations go on with their next time.'
    : error
      ? 'Waiting posts go out one after another. Automations go on with their next time.'
      : 'Checking what is waiting...';

  return (
    <ConfirmPublic
      open
      title="Resume posting?"
      account={account}
      posts={[]}
      text={text}
      confirmLabel="Resume posting"
      onConfirm={resume}
      onClose={onClose}
    />
  );
}
