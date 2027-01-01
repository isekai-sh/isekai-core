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

import { useState, type ReactNode } from 'react';
import type { AutomationRow } from '@isekai/shared/api';
import { MAX_POSTS } from '@isekai/shared/automation-text';
import { MoreMenu } from '@/components/shared/MoreMenu';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { errorText } from '@/lib/request';
import { useAccount } from '@/stores/session';
import { NumberField } from './NumberField';
import { count } from './run-text';
import type { useAutomationActions } from './useAutomationActions';

interface AutomationMenuProps {
  automation: AutomationRow;
  actions: ReturnType<typeof useAutomationActions>;
  /** Left out on its own page */
  hasOpen?: boolean;
  onDeleted?(): void;
}

/** Everything else one can do with an automation, and the two questions that go with it. */
export function AutomationMenu({ automation, actions, hasOpen, onDeleted }: AutomationMenuProps) {
  const [asking, setAsking] = useState<'run' | 'delete' | null>(null);
  const { id, name, on, block } = automation;
  const close = () => setAsking(null);
  return (
    <>
      <MoreMenu
        label={`More for ${name}`}
        items={[
          ...(hasOpen ? [{ label: 'Open', to: `/automations/${id}` }] : []),
          {
            label: 'Run now',
            onClick: () => setAsking('run'),
            disabledReason: !on
              ? 'Turn it on first'
              : block?.reason === 'paused'
                ? 'Posting is paused'
                : block?.reason === 'reconnect'
                  ? 'Reconnect DeviantArt first'
                  : undefined,
          },
          { label: 'History', to: `/automations/history?automation=${id}` },
          { label: 'Duplicate', onClick: () => void actions.duplicate(automation) },
          { label: 'Delete', onClick: () => setAsking('delete'), danger: true },
        ]}
      />
      {asking === 'run' && (
        <RunNow
          automation={automation}
          onRun={(posts) => actions.run(automation, posts)}
          onClose={close}
        />
      )}
      {asking === 'delete' && (
        <Question
          title={`Delete ${name}?`}
          text="It stops posting, and its history is deleted too. Posts it published stay. This cannot be undone."
          confirm="Delete"
          danger
          onConfirm={async () => {
            await actions.remove(automation);
            onDeleted?.();
          }}
          onClose={close}
        />
      )}
    </>
  );
}

function RunNow({
  automation,
  onRun,
  onClose,
}: {
  automation: AutomationRow;
  onRun(posts: number): Promise<void>;
  onClose(): void;
}) {
  const { username } = useAccount();
  const { name, audience, privateOnly, schedule } = automation;
  const [posts, setPosts] = useState(schedule[0]?.posts ?? 1);
  const images = count(posts, 'image');
  const text =
    audience.type === 'subscribers'
      ? `They go to subscribers of ${audience.tiers.join(', ')} of ${username}, after the check in your browser helper.`
      : privateOnly
        ? `They are uploaded to ${username} as Private on DeviantArt. Nobody else sees them.`
        : `They go to ${username} and are public at once.`;
  return (
    <Question
      title={`Run ${name} now?`}
      text={`${text} Its planned times stay as they are.`}
      confirm={
        audience.type === 'subscribers'
          ? `Send ${images}`
          : privateOnly
            ? `Upload ${images} to ${username}`
            : `Post ${images} to ${username}`
      }
      onConfirm={() => onRun(posts)}
      onClose={onClose}
    >
      <div className="flex items-center gap-2 text-sm">
        Take
        <NumberField label="Number of images" value={posts} max={MAX_POSTS} onChange={setPosts} />
        {posts === 1 ? 'image' : 'images'}
      </div>
    </Question>
  );
}

/** Stays open with the reason if the answer is an error. */
function Question({
  title,
  text,
  confirm,
  danger = false,
  onConfirm,
  onClose,
  children,
}: {
  title: string;
  text: string;
  confirm: string;
  danger?: boolean;
  onConfirm(): Promise<void>;
  onClose(): void;
  children?: ReactNode;
}) {
  const [isBusy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answer = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      onClose();
    } catch (reason) {
      setError(errorText(reason));
      setBusy(false);
    }
  };
  return (
    <AlertDialog open onOpenChange={(isOpen) => !isOpen && !isBusy && onClose()}>
      <AlertDialogContent className="w-[calc(100%-2rem)]">
        <AlertDialogHeader>
          <AlertDialogTitle className="[overflow-wrap:anywhere]">{title}</AlertDialogTitle>
          <AlertDialogDescription>{text}</AlertDialogDescription>
        </AlertDialogHeader>
        {children}
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isBusy} className="h-11 sm:h-9">
            Cancel
          </AlertDialogCancel>
          <Button
            variant={danger ? 'destructive' : 'default'}
            disabled={isBusy}
            onClick={() => void answer()}
            className="h-11 sm:h-9"
          >
            {confirm}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
