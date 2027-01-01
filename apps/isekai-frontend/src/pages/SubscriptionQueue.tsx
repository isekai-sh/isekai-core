/*
 * Copyright (C) 2025 Isekai
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import { ErrorState } from '@/components/ErrorState';
import { subscriptionQueue, type SubscriptionQueueItem } from '@/lib/api';
import {
  SubscriptionTierTargets,
  buildSubscriptionTargetTierNames,
  subscriptionTierTargetError,
} from '@/components/SubscriptionTierTargets';

export function SubscriptionQueue() {
  const { toast } = useToast();
  const [items, setItems] = useState<SubscriptionQueueItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [submitting, setSubmitting] = useState(false);
  const [tierName, setTierName] = useState('');
  const [additionalTierNames, setAdditionalTierNames] = useState<string[]>([]);
  const [quantity, setQuantity] = useState(1);
  const [selectionMethod, setSelectionMethod] = useState<'random' | 'fifo' | 'lifo'>('fifo');
  const [dryRun, setDryRun] = useState(true);

  const load = useCallback(async () => {
    try {
      setLoading(true);
      const response = await subscriptionQueue.list({ limit: 100 });
      setItems(response.items);
      setLoadError(null);
    } catch (error) {
      setLoadError(error);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const fillQueue = async () => {
    if (subscriptionTierTargetError(tierName, additionalTierNames)) return;
    try {
      setSubmitting(true);
      const result = await subscriptionQueue.fill({
        targetTierName: tierName.trim(),
        targetTierNames: buildSubscriptionTargetTierNames(tierName, additionalTierNames),
        quantity,
        selectionMethod,
        dryRun,
      });
      toast({
        title: result.dryRun ? 'Dry run queued' : 'Subscription update queued',
        description: result.message,
      });
      await load();
    } catch (error) {
      toast({
        title: 'Could not fill queue',
        description: error instanceof Error ? error.message : 'Unknown error',
        variant: 'destructive',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const retry = async (id: string) => {
    try {
      await subscriptionQueue.retry(id);
      await load();
    } catch (error) {
      toast({
        title: 'Could not retry job',
        description: error instanceof Error ? error.message : 'Unknown error',
        variant: 'destructive',
      });
    }
  };

  return (
    <div className="container mx-auto max-w-6xl space-y-6 p-6">
      <div>
        <h1 className="text-3xl font-bold">Subscription Queue</h1>
        <p className="text-muted-foreground">
          Prepare Core drafts in Sta.sh, then let the Chrome agent assign their DeviantArt tier.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Queue drafts</CardTitle>
          <CardDescription>
            Dry run is the safe default: Chrome stops before Save Changes.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-4">
          <div className="space-y-2 md:col-span-2">
            <Label htmlFor="tier-name">Content tier</Label>
            <Input
              id="tier-name"
              value={tierName}
              onChange={(event) => setTierName(event.target.value)}
              placeholder="Tall"
            />
          </div>
          <div className="md:col-span-4">
            <SubscriptionTierTargets
              primaryTierName={tierName}
              additionalTierNames={additionalTierNames}
              onChange={setAdditionalTierNames}
              disabled={submitting}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="quantity">Quantity</Label>
            <Input
              id="quantity"
              type="number"
              min={1}
              max={50}
              value={quantity}
              onChange={(event) =>
                setQuantity(Math.max(1, Math.min(50, Number(event.target.value) || 1)))
              }
            />
          </div>
          <div className="space-y-2">
            <Label>Selection</Label>
            <Select
              value={selectionMethod}
              onValueChange={(value: 'random' | 'fifo' | 'lifo') => setSelectionMethod(value)}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="fifo">Oldest first (FIFO)</SelectItem>
                <SelectItem value="lifo">Newest first (LIFO)</SelectItem>
                <SelectItem value="random">Random</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center justify-between rounded-lg border p-3 md:col-span-3">
            <div>
              <Label>Dry run</Label>
              <p className="text-xs text-muted-foreground">
                Verify account, item mapping, and tier selector without saving.
              </p>
            </div>
            <Switch checked={dryRun} onCheckedChange={setDryRun} />
          </div>
          <Button
            className="self-center"
            onClick={fillQueue}
            disabled={
              submitting || Boolean(subscriptionTierTargetError(tierName, additionalTierNames))
            }
          >
            {submitting ? 'Queuing…' : 'Queue items'}
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-row items-center justify-between">
          <div>
            <CardTitle>Jobs</CardTitle>
            <CardDescription>
              {loadError === null || items.length > 0
                ? `${items.length} recent job${items.length === 1 ? '' : 's'}`
                : 'Not loaded'}
            </CardDescription>
          </div>
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className="mr-2 h-4 w-4" /> Refresh
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          {loadError !== null && (
            <ErrorState
              compact
              title="Subscription jobs could not be loaded"
              error={loadError}
              onRetry={load}
              isRetrying={loading}
            />
          )}
          {!loading && loadError === null && items.length === 0 && (
            <p className="py-8 text-center text-muted-foreground">No subscription jobs yet.</p>
          )}
          {items.map((item) => (
            <div
              key={item.id}
              className="flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center"
            >
              {item.deviation.thumbnailUrl && (
                <img
                  src={item.deviation.thumbnailUrl}
                  alt=""
                  className="h-16 w-16 rounded object-cover"
                />
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{item.deviation.title}</p>
                <p className="text-sm text-muted-foreground">
                  {(item.targetTiers?.length ? item.targetTiers : [item.targetTier])
                    .map((tier) => tier.name)
                    .join(' + ')}{' '}
                  · attempt {item.attempts}/3
                </p>
                {item.errorMessage && (
                  <p className="mt-1 text-sm text-destructive">{item.errorMessage}</p>
                )}
              </div>
              <div className="flex items-center gap-2">
                {item.dryRun && <Badge variant="outline">Dry run</Badge>}
                <Badge
                  variant={
                    item.status === 'completed'
                      ? 'default'
                      : item.status === 'failed' || item.status === 'needs_attention'
                        ? 'destructive'
                        : 'secondary'
                  }
                >
                  {item.status === 'needs_attention' && <AlertTriangle className="mr-1 h-3 w-3" />}
                  {item.status.replace('_', ' ')}
                </Badge>
                {(item.status === 'failed' || item.status === 'needs_attention') && (
                  <Button size="sm" variant="outline" onClick={() => void retry(item.id)}>
                    Retry
                  </Button>
                )}
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
