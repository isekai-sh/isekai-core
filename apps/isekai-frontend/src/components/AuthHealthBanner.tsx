/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 */

import { useState } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { session } from '@/lib/api/session';
import { useAccount } from '@/stores/session';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';

export function AuthHealthBanner() {
  const account = useAccount();
  const { toast } = useToast();
  const [reconnecting, setReconnecting] = useState(false);

  if (!account.needsReconnect) return null;

  const reconnect = async () => {
    setReconnecting(true);
    try {
      const { pathname, search } = window.location;
      const { url } = await session.start({
        intent: 'reconnect',
        accountId: account.id,
        returnTo: pathname + search,
      });
      window.location.assign(url);
    } catch {
      toast({
        title: 'Could not start reconnect',
        description: 'Please try again. Your scheduled posts remain preserved.',
        variant: 'destructive',
      });
    } finally {
      setReconnecting(false);
    }
  };

  return (
    <div role="alert" className="border-b border-destructive/30 bg-destructive/10 px-4 py-3">
      <div className="mx-auto flex max-w-7xl flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-destructive" />
          <div>
            <p className="font-medium">DeviantArt needs to be reconnected</p>
            <p className="text-sm text-muted-foreground">
              Automations are paused for @{account.username}. Scheduled posts are preserved and
              resume after reconnecting.
            </p>
          </div>
        </div>
        <Button variant="destructive" size="sm" onClick={reconnect} disabled={reconnecting}>
          {reconnecting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Reconnect DeviantArt
        </Button>
      </div>
    </div>
  );
}
