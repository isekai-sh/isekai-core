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
import { ToastAction } from '@/components/ui/toaster';
import { openToasts, toast } from '@/hooks/use-toast';
import { errorText } from '@/lib/request';
import { isPlainKey } from '@/lib/keyboard';

export interface NotifyOptions {
  /** Offered for 10 seconds, also with Z */
  undo?: () => Promise<void>;
  link?: { to: string; label: string };
  tone?: 'error';
}

/** By the id of the message */
const undos = new Map<string, () => void>();

/** Says what happened, with a way back or a link to the result. An error stays until closed. */
export function notify(message: string, { undo, link, tone }: NotifyOptions = {}): void {
  const isError = tone === 'error';
  const { id, dismiss } = toast({
    description: message,
    variant: isError ? 'destructive' : 'default',
    type: isError ? 'foreground' : 'background',
    duration: isError ? Infinity : undo ? 10_000 : 5_000,
    action: undo ? (
      <ToastAction altText="Undo with Z" onClick={() => undos.get(id)?.()}>
        Undo
        <kbd
          aria-hidden="true"
          className="ml-2 font-mono text-xs text-muted-foreground touch:hidden"
        >
          Z
        </kbd>
      </ToastAction>
    ) : link ? (
      <ToastAction altText={link.label} asChild>
        <Link to={link.to}>{link.label}</Link>
      </ToastAction>
    ) : undefined,
  });
  if (!undo) return;
  undos.set(id, () => {
    // Only once, by the button or the key
    undos.delete(id);
    dismiss();
    undo().catch((error) => notify(errorText(error), { tone: 'error' }));
  });
}

window.addEventListener('keydown', (event) => {
  const open = openToasts();
  for (const id of undos.keys()) if (!open.includes(id)) undos.delete(id);
  if (!isPlainKey(event, 'z')) return;
  const newest = [...undos.values()].at(-1);
  if (!newest) return;
  event.preventDefault();
  newest();
});
