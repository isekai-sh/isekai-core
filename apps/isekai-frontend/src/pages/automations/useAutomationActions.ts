import { useState } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import type { AutomationList, AutomationRow } from '@isekai/shared/api';
import { notify } from '@/components/shared/notify';
import { automations } from '@/lib/api/automations';
import { automationKeys, refreshPosts } from '@/lib/query-keys';
import { ApiError, errorText } from '@/lib/request';
import { formatServerDateTime } from '@/lib/timezone';

/** Shows an automation as the server returned it, and refreshes what depends on it. */
export function showAutomation(client: QueryClient, row: AutomationRow): void {
  client.setQueryData(automationKeys.detail(row.id), row);
  client.setQueryData<AutomationList>(automationKeys.list, (data) => {
    if (!data) return data;
    const isKnown = data.automations.some(({ id }) => id === row.id);
    return {
      ...data,
      automations: isKnown
        ? data.automations.map((other) => (other.id === row.id ? row : other))
        : [...data.automations, row],
    };
  });
  void refreshPosts(client);
}

/** "on. Next: Fri 1 Jan, 20:30 GMT+7", or why it will not post. */
export function stateText(row: AutomationRow): string {
  if (!row.on) return 'off';
  if (row.block) return `on. ${row.block.text}`;
  return row.nextAt ? `on. Next: ${formatServerDateTime(row.nextAt)}` : 'on';
}

/** What the switch and the menu of an automation do. Each says what happened. */
export function useAutomationActions() {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [busyId, setBusyId] = useState<string | null>(null);

  const failed = (row: AutomationRow, error: unknown) =>
    notify(`${row.name}: ${errorText(error)}`, {
      tone: 'error',
      ...(error instanceof ApiError &&
        error.status === 400 && { link: { to: `/automations/${row.id}`, label: 'Open' } }),
    });

  /** Sends the state that is wanted and shows the one that came back (M9). */
  async function setOn(
    row: AutomationRow,
    on: boolean,
    isUndo = false
  ): Promise<AutomationRow | null> {
    setBusyId(row.id);
    try {
      const saved = await automations.setOn(row.id, on);
      showAutomation(client, saved);
      const late =
        !on && saved.lateByUpTo > 0
          ? `. A post it took in the last ${saved.lateByUpTo} minutes can still go out`
          : '';
      notify(
        `${saved.name} is ${stateText(saved)}${late}`,
        isUndo ? {} : { undo: async () => void (await setOn(saved, !on, true)) }
      );
      return saved;
    } catch (error) {
      failed(row, error);
      // The switch shows what is true, also if the answer was lost
      void client.invalidateQueries({ queryKey: automationKeys.all });
      return null;
    } finally {
      setBusyId(null);
    }
  }

  return {
    busyId,
    setOn,
    duplicate: async (row: AutomationRow) => {
      try {
        const copy = await automations.duplicate(row.id);
        showAutomation(client, copy);
        notify(`This is the copy of ${row.name}. It is off until you turn it on.`);
        // A copy is made to be changed
        navigate(`/automations/${copy.id}`);
      } catch (error) {
        failed(row, error);
      }
    },
    dismissNotice: async (row: AutomationRow) => {
      try {
        showAutomation(client, await automations.dismissNotice(row.id));
      } catch (error) {
        failed(row, error);
      }
    },
    /** Throws, for the window that asked. */
    remove: async (row: AutomationRow) => {
      await automations.remove(row.id);
      client.setQueryData<AutomationList>(
        automationKeys.list,
        (data) =>
          data && {
            ...data,
            automations: data.automations.filter(({ id }) => id !== row.id),
          }
      );
      notify(`${row.name} is deleted`);
      void refreshPosts(client);
    },
    /** Throws, for the window that asked. */
    run: async (row: AutomationRow, posts: number) => {
      await automations.run(row.id, posts);
      notify(`${row.name} takes ${posts === 1 ? '1 image' : `${posts} images`} within a minute`, {
        link: { to: `/automations/history?automation=${row.id}`, label: 'History' },
      });
      void refreshPosts(client);
    },
  };
}
