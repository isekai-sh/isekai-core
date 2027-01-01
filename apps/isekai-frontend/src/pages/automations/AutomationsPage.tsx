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

import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Pause, Plus } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { AutomationRow, Lasts } from '@isekai/shared/api';
import { postsPerDay } from '@isekai/shared/automation-text';
import { ErrorState } from '@/components/ErrorState';
import { EmptyState } from '@/components/shared/EmptyState';
import { ListSkeleton } from '@/components/shared/ListSkeleton';
import { PageHeader } from '@/components/shared/PageHeader';
import { PauseDialog } from '@/components/shared/PauseDialog';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { useCounts } from '@/hooks/useCounts';
import { automations } from '@/lib/api/automations';
import { livePolling } from '@/lib/query-client';
import { automationKeys } from '@/lib/query-keys';
import { LastsText } from '@/pages/posts/coming/LastsText';
import { AutomationMenu } from './AutomationMenu';
import { AutomationStatus, LastRun, Notice } from './AutomationStatus';
import { MoreImages } from './MoreImages';
import { useAutomationActions } from './useAutomationActions';

export const AUTOMATION_TABS = [
  { to: '/automations', label: 'Automations' },
  { to: '/automations/history', label: 'History' },
];

/** Keeps the order of the first load, so that no row jumps away from the finger that switched it. */
function useSteadyOrder(rows: AutomationRow[] | undefined): AutomationRow[] {
  const order = useRef<string[]>([]);
  if (!rows) return [];
  for (const { id } of rows) if (!order.current.includes(id)) order.current.push(id);
  const place = ({ id }: AutomationRow) => order.current.indexOf(id);
  return [...rows].sort((a, b) => place(a) - place(b));
}

const NewAutomation = () => (
  <Button asChild className="h-11 sm:h-9">
    <Link to="/automations/new">
      <Plus /> New automation
    </Link>
  </Button>
);

/** What posts by itself, when, and what is in its way. */
export default function AutomationsPage() {
  const query = useQuery({
    queryKey: automationKeys.list,
    queryFn: automations.list,
    ...livePolling,
  });
  const rows = useSteadyOrder(query.data?.automations);

  return (
    <>
      <PageHeader
        title="Automations"
        tabs={AUTOMATION_TABS}
        action={rows.length > 0 && <NewAutomation />}
      />
      {query.isPending ? (
        <ListSkeleton kind="rows" count={5} />
      ) : !query.data ? (
        <ErrorState
          title="Automations could not be loaded"
          error={query.error}
          onRetry={query.refetch}
          isRetrying={query.isFetching}
        />
      ) : rows.length === 0 ? (
        <EmptyState
          title="Nothing posts by itself yet"
          text="An automation takes images from Ready and posts them at the times you choose, for everyone or for subscribers."
          action={<NewAutomation />}
        />
      ) : (
        <>
          <Summary rows={rows} lasts={query.data.lasts} />
          <AutomationList rows={rows} />
        </>
      )}
    </>
  );
}

/** The one that takes most images, if there is a choice. */
function largest(rows: AutomationRow[]): { name: string; perDay: number } | null {
  const active = rows
    .filter(({ on }) => on)
    .map(({ name, schedule }) => ({ name, perDay: postsPerDay(schedule) }))
    .sort((a, b) => b.perDay - a.perDay);
  return active.length > 1 && active[0].perDay > active[1].perDay ? active[0] : null;
}

/** How long it can go on like this, who takes the most, and how to stop all of it. */
function Summary({ rows, lasts }: { rows: AutomationRow[]; lasts: Lasts | null }) {
  const { data: counts } = useCounts();
  const [isPausing, setPausing] = useState(false);
  const most = largest(rows);
  const perDay = most && Math.round(most.perDay);
  return (
    <div className="-mt-2 mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
      <div className="min-w-0 flex-1 basis-64">
        <p>
          <LastsText lasts={lasts} />
        </p>
        {most && (
          <p className="text-muted-foreground [overflow-wrap:anywhere]">
            {most.name} takes the most: {perDay ? `about ${perDay} a day` : 'less than 1 a day'}.
          </p>
        )}
      </div>
      {lasts?.left === 0 && <MoreImages />}
      {(counts?.paused || rows.some(({ on }) => on)) && (
        <Button
          variant="outline"
          size="sm"
          className="h-11 sm:h-8"
          onClick={() => setPausing(true)}
        >
          <Pause /> {counts?.paused ? 'Change the pause' : 'Pause posting'}
        </Button>
      )}
      {isPausing && <PauseDialog onClose={() => setPausing(false)} />}
    </div>
  );
}

function AutomationList({ rows }: { rows: AutomationRow[] }) {
  const actions = useAutomationActions();
  return (
    <ul className="-mt-4">
      {rows.map((automation) => {
        const { id, name, on, sentence, notice } = automation;
        return (
          <li key={id} className="flex gap-3 border-b py-4">
            <label className="-my-2 flex h-11 w-11 shrink-0 items-center justify-center">
              <Switch
                aria-label={`${name} is ${on ? 'on' : 'off'}`}
                checked={on}
                disabled={actions.busyId === id}
                onCheckedChange={(wanted) => void actions.setOn(automation, wanted)}
              />
            </label>
            <div className="min-w-0 flex-1 space-y-1 lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,4fr)] lg:gap-x-6 lg:space-y-0">
              <div className="min-w-0">
                <Link
                  to={`/automations/${id}`}
                  className="font-medium [overflow-wrap:anywhere] hover:underline"
                >
                  {name}
                </Link>
                <p className="line-clamp-3 text-sm text-muted-foreground">{sentence}</p>
              </div>
              <div className="min-w-0">
                <AutomationStatus automation={automation} />
                <LastRun automation={automation} />
              </div>
              {notice && (
                <div className="pt-2 lg:col-span-2">
                  <Notice text={notice} onDismiss={() => void actions.dismissNotice(automation)} />
                </div>
              )}
            </div>
            <div className="-my-1 shrink-0">
              <AutomationMenu automation={automation} actions={actions} hasOpen />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
