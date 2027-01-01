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
import { useCounts } from '@/hooks/useCounts';
import { Button } from '@/components/ui/button';
import { pause } from '@/lib/api/home';
import { refreshPosts } from '@/lib/query-keys';
import { formatServerDateTime } from '@/lib/timezone';
import { useAccount } from '@/stores/session';
import { ConfirmPublic } from './ConfirmPublic';

/** On every page while posting is paused. */
export function PauseBanner() {
  const account = useAccount();
  const queryClient = useQueryClient();
  const { data: counts } = useCounts();
  const [isAsking, setAsking] = useState(false);
  const paused = counts?.paused;
  if (!paused) return null;

  const resume = async () => {
    await pause.resume();
    await refreshPosts(queryClient);
  };
  const waiting = paused.waiting === 1 ? '1 post goes out' : `${paused.waiting} posts go out`;
  const first = paused.firstAt ? ` from ${formatServerDateTime(paused.firstAt)}` : '';
  const last = paused.lastAt ? `, the last on ${formatServerDateTime(paused.lastAt)}` : '';

  return (
    <div role="status" className="flex flex-wrap items-center gap-3 border-b bg-card px-4 py-2">
      <p className="text-sm">
        {paused.until
          ? `Posting is paused until ${formatServerDateTime(paused.until)}.`
          : 'Posting is paused until you resume it.'}
      </p>
      <Button size="sm" variant="outline" onClick={() => setAsking(true)}>
        Resume now
      </Button>
      <ConfirmPublic
        open={isAsking}
        title="Resume posting?"
        account={account}
        posts={[]}
        text={
          paused.waiting > 0
            ? `${waiting}${first}${last}.`
            : 'No post is waiting. Automations go on with their next time.'
        }
        confirmLabel="Resume posting"
        onConfirm={resume}
        onClose={() => setAsking(false)}
      />
    </div>
  );
}
