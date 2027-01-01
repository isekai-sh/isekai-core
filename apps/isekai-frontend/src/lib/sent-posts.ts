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

import type { QueryClient } from '@tanstack/react-query';
import { create } from 'zustand';
import type { PostRow } from '@isekai/shared/api';
import { notify } from '@/components/shared/notify';
import { loadRows, refreshAround, showChanged } from '@/lib/post-lists';
import { postKeys } from '@/lib/query-keys';

interface SentPost {
  post: PostRow;
  /** Why it failed before, so that Failed can keep it in its place */
  problem: PostRow['problem'];
}

/** Posts that were sent from this tab and have no result yet, by id. */
export const useSentPosts = create<Record<string, SentPost>>(() => ({}));

const isUnderWay = ({ state }: PostRow) =>
  state === 'sending' || state === 'scheduled' || state === 'waiting_helper';

/** Most posts are live within seconds. Somebody who pressed Publish waits for that. */
const CLOSE_LOOK_MS = 2_000;
const CLOSE_LOOK_FOR_MS = 60_000;

const watching = new WeakSet<QueryClient>();
let timer: ReturnType<typeof setTimeout> | undefined;
let isChecking = false;

function forget(ids: string[]): void {
  const left = Object.entries(useSentPosts.getState()).filter(([id]) => !ids.includes(id));
  useSentPosts.setState(Object.fromEntries(left), true);
}

function report(live: PostRow[], failed: PostRow[]): void {
  if (live.length > 0) {
    const [{ title, audience, id }] = live;
    notify(
      live.length > 1
        ? `${live.length} posts are out`
        : audience
          ? `${title} was sent to subscribers of ${audience.tiers.join(', ')}`
          : `${title} is live on DeviantArt`,
      {
        link: {
          to: live.length > 1 ? '/posts/published' : `/posts/published?post=${id}`,
          label: 'Show',
        },
      }
    );
  }
  if (failed.length > 0) {
    const [{ title, problem, id }] = failed;
    notify(
      failed.length > 1
        ? `${failed.length} posts failed: ${problem?.text ?? 'see why in Failed'}`
        : `${title} failed: ${problem?.text ?? 'see why in Failed'}`,
      {
        tone: 'error',
        link: {
          to: failed.length > 1 ? '/posts/failed' : `/posts/failed?post=${id}`,
          label: 'Show',
        },
      }
    );
  }
}

async function check(client: QueryClient): Promise<void> {
  const ids = Object.keys(useSentPosts.getState());
  if (isChecking || ids.length === 0) return;
  isChecking = true;
  try {
    const rows = await loadRows(ids);
    const byId = new Map(rows.map((row) => [row.id, row]));
    const sent = useSentPosts.getState();
    useSentPosts.setState(
      Object.fromEntries(
        Object.entries(sent).map(([id, one]) => [id, { ...one, post: byId.get(id) ?? one.post }])
      ),
      true
    );
    const done = ids.filter((id) => !byId.has(id) || !isUnderWay(byId.get(id)!));
    if (done.length === 0) return;
    forget(done);
    showChanged(client, rows);
    report(
      rows.filter(({ state }) => state === 'published'),
      rows.filter(({ state }) => state === 'failed')
    );
    await refreshAround(client);
  } catch {
    // Asks again with the next counts
  } finally {
    isChecking = false;
  }
}

function lookClosely(client: QueryClient, until = Date.now() + CLOSE_LOOK_FOR_MS): void {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    await check(client);
    const isWaiting = Object.keys(useSentPosts.getState()).length > 0;
    if (isWaiting && Date.now() < until) lookClosely(client, until);
  }, CLOSE_LOOK_MS);
}

/** Says when these posts are live or have failed, also if another page is open by then. */
export function watchSent(client: QueryClient, sent: PostRow[], before: PostRow[]): void {
  const problems = new Map(before.map(({ id, problem }) => [id, problem]));
  useSentPosts.setState(
    Object.fromEntries(
      sent
        .filter(isUnderWay)
        .map((post) => [post.id, { post, problem: problems.get(post.id) ?? null }])
    )
  );
  lookClosely(client);
  if (watching.has(client)) return;
  watching.add(client);
  // Later with the counts, which are read every 10 seconds
  client.getQueryCache().subscribe(({ type, query, ...event }) => {
    if (type !== 'updated' || query.queryKey.join() !== postKeys.counts.join()) return;
    const { action } = event as { action?: { type: string } };
    if (action?.type === 'success') void check(client);
  });
}
