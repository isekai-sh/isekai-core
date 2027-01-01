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
import { toast } from '@/hooks/use-toast';
import { errorText } from '@/lib/request';

export interface NotifyOptions {
  undo?: () => Promise<void>;
  link?: { to: string; label: string };
  tone?: 'error';
}

/** Says what happened, with a way back or a link to the result. */
export function notify(message: string, { undo, link, tone }: NotifyOptions = {}): void {
  const runUndo = () => undo?.().catch((error) => notify(errorText(error), { tone: 'error' }));
  toast({
    description: message,
    variant: tone === 'error' ? 'destructive' : 'default',
    duration: tone === 'error' ? Infinity : undo ? 10_000 : 5_000,
    action: undo ? (
      <ToastAction altText="Undo" onClick={() => void runUndo()}>
        Undo
      </ToastAction>
    ) : link ? (
      <ToastAction altText={link.label} asChild>
        <Link to={link.to}>{link.label}</Link>
      </ToastAction>
    ) : undefined,
  });
}
