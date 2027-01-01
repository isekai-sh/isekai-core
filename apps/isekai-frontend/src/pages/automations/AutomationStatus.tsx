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
import type { AutomationBlock, AutomationRow } from '@isekai/shared/api';
import { useAddImages } from '@/components/add/add-images';
import { TimeText } from '@/components/shared/TimeText';
import { Button } from '@/components/ui/button';
import { runReason, runText } from './run-text';

/** Whether it will post, and when. One that cannot is never shown as fine. */
export function AutomationStatus({ automation }: { automation: AutomationRow }) {
  const { on, block, warning, nextAt } = automation;
  if (!on) return <p className="text-sm text-muted-foreground">Off</p>;
  if (block) {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="text-sm text-warning">{block.text}</p>
        <BlockFix block={block} automationId={automation.id} />
      </div>
    );
  }
  return (
    <div className="text-sm">
      <p>
        {nextAt ? <>Next: {<TimeText at={nextAt} />}</> : 'On. The next time is being planned.'}
      </p>
      {warning && <p className="text-warning">On, but {lowerFirst(warning)}</p>}
    </div>
  );
}

const lowerFirst = (text: string) => text[0].toLowerCase() + text.slice(1);

/** The button that removes what is in the way. A pause has its button in the banner above. */
function BlockFix({ block, automationId }: { block: AutomationBlock; automationId: string }) {
  const openAddImages = useAddImages((state) => state.open);
  const link = (to: string, label: string) => (
    <Button asChild variant="outline" size="sm" className="h-11 sm:h-8">
      <Link to={to}>{label}</Link>
    </Button>
  );
  switch (block.fix) {
    case 'add_images':
      return (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-11 sm:h-8"
          onClick={() => openAddImages()}
        >
          Add images
        </Button>
      );
    case 'helper':
      return link('/settings/connections', 'How to fix');
    case 'reconnect':
      return link('/settings/accounts', 'Reconnect');
    case 'edit':
      return link(`/automations/${automationId}`, 'Add a time');
    case 'resume':
      return null;
  }
}

/** "Last: today 15:30, 1 of 1 went out", with the reason if it was less. */
export function LastRun({ automation }: { automation: AutomationRow }) {
  const { last } = automation;
  if (!last) return <p className="text-sm text-muted-foreground">Has not run yet</p>;
  const reason = runReason(last);
  return (
    <p className="text-sm text-muted-foreground">
      <Link
        to={`/automations/history?automation=${automation.id}`}
        className="inline-block py-1 hover:text-foreground hover:underline sm:py-0"
      >
        Last: <TimeText at={last.plannedUntil ?? last.plannedFor} />, {lowerFirst(runText(last))}
        {reason && `. ${reason}`}
      </Link>
    </p>
  );
}

/** What an update changed, until it is dismissed or the automation is saved. */
export function Notice({ text, onDismiss }: { text: string; onDismiss(): void }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-secondary px-3 py-2 text-sm">
      <p className="min-w-0 flex-1 basis-60">{text}</p>
      <Button type="button" variant="ghost" size="sm" className="h-11 sm:h-8" onClick={onDismiss}>
        Dismiss
      </Button>
    </div>
  );
}
