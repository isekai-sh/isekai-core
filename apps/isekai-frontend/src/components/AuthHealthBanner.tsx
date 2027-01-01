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

import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useLogin } from '@/hooks/useLogin';
import { openAddress } from '@/lib/account-address';
import { useAccount } from '@/stores/session';

/** On every page of an account that DeviantArt does not let post any more. */
export function AuthHealthBanner() {
  const account = useAccount();
  const { start, isStarting } = useLogin();
  if (!account.needsReconnect) return null;

  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-x-4 gap-y-3 border-b border-destructive/40 bg-destructive/10 px-4 py-3"
    >
      <AlertTriangle aria-hidden="true" className="h-5 w-5 shrink-0 text-red-400" />
      <div className="min-w-0 flex-1 basis-60 text-sm">
        <p className="font-medium [overflow-wrap:anywhere]">
          Nothing is posted for {account.username} until you reconnect it
        </p>
        <p className="text-muted-foreground">
          DeviantArt ended the connection. Your posts are safe, and the waiting ones go out one
          after the other once it is back.
        </p>
      </div>
      <Button
        className="w-full sm:w-auto"
        disabled={isStarting}
        onClick={() =>
          void start({ intent: 'reconnect', accountId: account.id, returnTo: openAddress() })
        }
      >
        Reconnect {account.username}
      </Button>
    </div>
  );
}
