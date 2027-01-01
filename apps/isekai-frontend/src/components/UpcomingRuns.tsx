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

import { Link } from 'react-router-dom';
import { describePosts } from '@isekai/shared/schedule';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { UpcomingRun } from '@/lib/api';
import { formatServerDateTime } from '@/lib/timezone';

function DraftBadge({ posts, ready }: Pick<UpcomingRun, 'posts' | 'ready'>) {
  if (ready >= posts) return <Badge variant="secondary">Enough drafts</Badge>;
  return (
    <Badge variant="destructive">{ready === 0 ? 'No drafts left' : `Only ${ready} ready`}</Badge>
  );
}

/** The coming runs of all automations, in order, and whether there are drafts for them. */
export function UpcomingRuns({ runs, automations }: { runs: UpcomingRun[]; automations: any[] }) {
  const rows = runs.flatMap((run) => {
    const automation = automations.find(({ id }) => id === run.automationId);
    return automation ? [{ ...run, automation }] : [];
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Up next</CardTitle>
        <CardDescription>
          Each post goes out within the automation's random delay after the run. All automations
          share the same drafts.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nothing is planned. Turn on an automation with a schedule rule to see its runs here.
          </p>
        ) : (
          <ol className="divide-y">
            {rows.map(({ automation, ...run }) => (
              <li
                key={run.ruleId + run.runAt}
                className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 text-sm"
              >
                <time dateTime={run.runAt} className="w-44 shrink-0 font-medium tabular-nums">
                  {formatServerDateTime(run.runAt)}
                </time>
                <span className="min-w-0 flex-1 basis-40">
                  <Link to={`/automation/${automation.id}`} className="hover:underline">
                    {automation.name}
                  </Link>
                  <span className="text-muted-foreground">
                    {' · '}
                    {describePosts(automation, run.posts)}
                  </span>
                </span>
                <DraftBadge posts={run.posts} ready={run.ready} />
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}
