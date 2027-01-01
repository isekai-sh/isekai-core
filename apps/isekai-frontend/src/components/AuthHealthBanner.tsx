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
    <div role="alert" className="border-b border-destructive/40 bg-destructive/10">
      <div className="mx-auto flex max-w-[1200px] flex-wrap items-center gap-x-3 gap-y-3 px-4 py-3 lg:px-6">
        <AlertTriangle aria-hidden="true" className="h-5 w-5 shrink-0 text-danger" />
        <div className="min-w-0 flex-1 basis-60 text-sm">
          <p className="font-medium">DeviantArt needs to be reconnected</p>
          <p className="text-muted-foreground [overflow-wrap:anywhere]">
            Nothing is posted for {account.username} until then. Your posts are safe, and the
            waiting ones go out one after the other afterwards.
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
    </div>
  );
}
