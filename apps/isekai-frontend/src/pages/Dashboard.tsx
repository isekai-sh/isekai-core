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
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

import { formatDistanceToNow } from 'date-fns';
import { useState } from 'react';
import {
  Activity,
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  Clock3,
  FileImage,
  History,
  RefreshCw,
  Server,
  ShoppingBag,
  Sparkles,
  TriangleAlert,
  Wifi,
  Zap,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type {
  DashboardComfyConnectionSummary,
  DashboardGenerationRunSummary,
  DashboardOverviewResponse,
} from '@isekai/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ComfyServerLog } from '@/components/ComfyServerLog';
import { Skeleton } from '@/components/ui/skeleton';
import { dashboard } from '@/lib/api';
import { cn } from '@/lib/utils';

const POLL_INTERVAL_MS = 15_000;

function MetricCard({
  label,
  value,
  detail,
  icon: Icon,
  href,
}: {
  label: string;
  value: number;
  detail: string;
  icon: typeof FileImage;
  href?: string;
}) {
  const content = (
    <Card
      className={cn(
        'h-full border-border/60 bg-card/70 transition-colors',
        href && 'hover:border-primary/50 hover:bg-card'
      )}
    >
      <CardContent className="flex h-full items-start justify-between gap-3 p-4">
        <div className="min-w-0">
          <p className="text-sm font-medium text-muted-foreground">{label}</p>
          <p className="mt-1 text-3xl font-semibold tabular-nums">{value.toLocaleString()}</p>
          <p className="mt-1 text-xs text-muted-foreground">{detail}</p>
        </div>
        <div className="rounded-lg bg-primary/10 p-2 text-primary">
          <Icon className="h-4 w-4" aria-hidden="true" />
        </div>
      </CardContent>
    </Card>
  );

  return href ? (
    <Link
      className="rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      to={href}
    >
      {content}
    </Link>
  ) : (
    content
  );
}

function GenerationEmptyState({
  connectionCount,
  generatorCount,
}: {
  connectionCount: number;
  generatorCount: number;
}) {
  const noConnections = connectionCount === 0;
  const noGenerators = !noConnections && generatorCount === 0;

  return (
    <div className="flex min-h-56 flex-1 flex-col items-center justify-center px-5 text-center">
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
        {noConnections ? (
          <Wifi className="h-6 w-6" aria-hidden="true" />
        ) : (
          <Sparkles className="h-6 w-6" aria-hidden="true" />
        )}
      </div>
      <h3 className="font-medium">
        {noConnections
          ? 'Connect a ComfyUI server'
          : noGenerators
            ? 'Create your first generator'
            : 'No active runs'}
      </h3>
      <p className="mt-1 max-w-sm text-sm text-muted-foreground">
        {noConnections
          ? 'Add the server that will execute Core generation workflows.'
          : noGenerators
            ? 'Save a workflow so Core can keep your drafts stocked.'
            : 'Queued and running generation workflows will appear here.'}
      </p>
      <Button asChild variant="outline" size="sm" className="mt-4">
        <Link to={noConnections ? '/generation?tab=connections' : '/generation'}>
          {noConnections
            ? 'Connect ComfyUI'
            : noGenerators
              ? 'Create generator'
              : 'Open Generation'}
        </Link>
      </Button>
    </div>
  );
}

function ActiveRunRow({ run }: { run: DashboardGenerationRunSummary }) {
  const startedAt = run.submittedAt ?? run.createdAt;

  return (
    <Link
      to="/generation?tab=active-runs"
      className="flex items-center justify-between gap-3 rounded-lg border border-border/60 p-3 transition-colors hover:border-primary/40 hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <p className="truncate text-sm font-medium">{run.generator.name}</p>
          <Badge variant={run.status === 'submitted' ? 'default' : 'secondary'}>
            {run.status === 'submitted' ? 'Running' : 'Queued'}
          </Badge>
        </div>
        <p className="mt-1 truncate text-xs text-muted-foreground">
          {run.connection.name} · started{' '}
          {formatDistanceToNow(new Date(startedAt), { addSuffix: true })}
        </p>
      </div>
      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </Link>
  );
}

function ActiveRunsCard({ generation }: { generation: DashboardOverviewResponse['generation'] }) {
  const activeConnectionIds = new Set(generation.activeRuns.map((run) => run.connection.id));
  const busyConnections = generation.connections.filter(
    (connection) => activeConnectionIds.has(connection.id) || connection.runningRunCount > 0
  );
  const logConnections =
    busyConnections.length > 0
      ? busyConnections
      : generation.generatorCount > 0
        ? generation.connections.filter((connection) => connection.enabled)
        : [];
  const [selectedConnectionId, setSelectedConnectionId] = useState<string | null>(null);
  const selectedConnection =
    logConnections.find((connection) => connection.id === selectedConnectionId) ??
    logConnections[0];
  const hasPoolActivity = generation.pooledRunningCount > 0;

  return (
    <Card className="flex h-full min-h-[22rem] flex-col">
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2 text-base">
            <Activity className="h-4 w-4 text-primary" aria-hidden="true" />
            Active runs
          </CardTitle>
          <CardDescription>
            Across {generation.enabledConnectionCount} enabled ComfyUI{' '}
            {generation.enabledConnectionCount === 1 ? 'server' : 'servers'}
          </CardDescription>
        </div>
        <Badge variant="secondary" className="tabular-nums">
          {generation.activeRunCount}
        </Badge>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col px-4 pb-4">
        {generation.activeRuns.length > 0 || hasPoolActivity || selectedConnection ? (
          <>
            <div className="space-y-2">
              {generation.activeRuns.slice(0, 3).map((run) => (
                <ActiveRunRow key={run.id} run={run} />
              ))}
              {generation.activeRuns.length === 0 && hasPoolActivity && (
                <div className="rounded-lg border border-border/60 p-3 text-sm text-muted-foreground">
                  {selectedConnection?.runningOwnerUsername
                    ? `@${selectedConnection.runningOwnerUsername} is currently using this ComfyUI pool.`
                    : 'A shared Core account is currently using this ComfyUI pool.'}
                </div>
              )}
              {generation.activeRuns.length === 0 && !hasPoolActivity && selectedConnection && (
                <div className="rounded-lg border border-border/60 p-3 text-sm text-muted-foreground">
                  No Core runs are active. The server log remains live.
                </div>
              )}
            </div>
            {logConnections.length > 1 && (
              <div className="flex flex-wrap gap-2 pt-3">
                {logConnections.map((connection) => (
                  <Button
                    key={connection.id}
                    type="button"
                    variant={selectedConnection?.id === connection.id ? 'secondary' : 'ghost'}
                    size="sm"
                    onClick={() => setSelectedConnectionId(connection.id)}
                  >
                    {connection.name}
                  </Button>
                ))}
              </div>
            )}
            {selectedConnection && (
              <div className="pt-3">
                <ComfyServerLog
                  connectionId={selectedConnection.id}
                  connectionName={selectedConnection.name}
                  ownerUsername={selectedConnection.runningOwnerUsername}
                  heightClassName="h-52"
                />
              </div>
            )}
            <div className="mt-auto flex items-center justify-between gap-3 pt-3">
              {generation.activeRunCount > 3 ? (
                <p className="text-xs text-muted-foreground">
                  +{generation.activeRunCount - 3} more queued or running
                </p>
              ) : (
                <span />
              )}
              <Button asChild variant="ghost" size="sm">
                <Link to="/generation?tab=active-runs">Open runs</Link>
              </Button>
            </div>
          </>
        ) : (
          <GenerationEmptyState
            connectionCount={generation.connectionCount}
            generatorCount={generation.generatorCount}
          />
        )}
      </CardContent>
    </Card>
  );
}

function ConnectionRow({ connection }: { connection: DashboardComfyConnectionSummary }) {
  const offlineSince = connection.enabled ? connection.unreachableSince : null;

  return (
    <div className="rounded-lg border border-border/60 p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <p className="truncate text-sm font-medium">{connection.name}</p>
            <Badge variant={offlineSince ? 'destructive' : 'outline'}>
              {offlineSince ? 'Offline' : connection.enabled ? 'Enabled' : 'Disabled'}
            </Badge>
          </div>
          <p className="mt-1 truncate font-mono text-xs text-muted-foreground">
            {connection.baseUrl}
          </p>
        </div>
        <Server className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
      </div>
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>
          {connection.enabledGeneratorCount}/{connection.generatorCount} generators enabled
        </span>
        <span>{connection.activeRunCount} yours queued/running</span>
        {connection.runningRunCount > 0 && (
          <span>
            {connection.runningRunCount} running in pool
            {connection.runningOwnerUsername ? ` · owner @${connection.runningOwnerUsername}` : ''}
          </span>
        )}
      </div>
      {offlineSince && (
        <p className="mt-2 break-words text-xs text-destructive">
          No answer for {formatDistanceToNow(new Date(offlineSince))}
          {connection.lastError ? `: ${connection.lastError}` : ''}
        </p>
      )}
      {connection.pausedGeneratorCount > 0 && (
        <p className="mt-2 text-xs text-destructive">
          <Link to="/generation" className="underline underline-offset-2">
            {connection.pausedGeneratorCount} generator
            {connection.pausedGeneratorCount === 1 ? '' : 's'} paused after repeated failures
          </Link>
        </p>
      )}
    </div>
  );
}

function ConnectionsCard({ generation }: { generation: DashboardOverviewResponse['generation'] }) {
  const needsGenerator = generation.connectionCount > 0 && generation.generatorCount === 0;

  return (
    <Card className="flex h-full min-h-[22rem] flex-col">
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2 text-base">
            <Wifi className="h-4 w-4 text-primary" aria-hidden="true" />
            ComfyUI connections
          </CardTitle>
          <CardDescription>
            {generation.enabledConnectionCount} enabled of {generation.connectionCount} configured
          </CardDescription>
        </div>
        <Badge variant="secondary" className="tabular-nums">
          {generation.connectionCount}
        </Badge>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col px-4 pb-4">
        {generation.connections.length > 0 ? (
          <>
            <div className="space-y-2">
              {generation.connections.slice(0, 5).map((connection) => (
                <ConnectionRow key={connection.id} connection={connection} />
              ))}
            </div>
            <div className="mt-auto flex items-center justify-between gap-3 pt-4">
              <p className="text-xs text-muted-foreground">
                {needsGenerator
                  ? 'Create a generator to use this connection.'
                  : `${generation.enabledGeneratorCount}/${generation.generatorCount} generators enabled`}
              </p>
              <Button asChild variant={needsGenerator ? 'outline' : 'ghost'} size="sm">
                <Link to={needsGenerator ? '/generation' : '/generation?tab=connections'}>
                  {needsGenerator ? 'Create generator' : 'Manage'}
                </Link>
              </Button>
            </div>
          </>
        ) : (
          <div className="flex min-h-56 flex-1 flex-col items-center justify-center px-5 text-center">
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
              <Server className="h-6 w-6" aria-hidden="true" />
            </div>
            <h3 className="font-medium">No ComfyUI connections</h3>
            <p className="mt-1 max-w-sm text-sm text-muted-foreground">
              Connect a server to run saved workflows from Core.
            </p>
            <Button asChild variant="outline" size="sm" className="mt-4">
              <Link to="/generation?tab=connections">Connect ComfyUI</Link>
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function AutomationSummaryCard({ enabled, total }: { enabled: number; total: number }) {
  return (
    <Link
      to="/automation"
      className="block rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      aria-label={`Automations: ${enabled} enabled, ${total} created`}
    >
      <Card className="border-border/60 transition-colors hover:border-primary/50 hover:bg-card">
        <CardContent className="flex flex-col gap-5 p-5 sm:flex-row sm:items-center">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Zap className="h-6 w-6" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="font-semibold">Automations</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Scheduling and publishing workflows
            </p>
          </div>
          <div className="grid w-full grid-cols-2 gap-3 sm:w-auto sm:min-w-64">
            <div className="rounded-lg bg-muted/40 px-4 py-3">
              <p className="text-2xl font-semibold tabular-nums">{enabled}</p>
              <p className="text-xs text-muted-foreground">Enabled</p>
            </div>
            <div className="rounded-lg bg-muted/40 px-4 py-3">
              <p className="text-2xl font-semibold tabular-nums">{total}</p>
              <p className="text-xs text-muted-foreground">Created</p>
            </div>
          </div>
          <ChevronRight
            className="hidden h-5 w-5 shrink-0 text-muted-foreground sm:block"
            aria-hidden="true"
          />
        </CardContent>
      </Card>
    </Link>
  );
}

function DashboardLoading() {
  return (
    <div className="space-y-6" role="status" aria-label="Loading dashboard">
      <div className="space-y-2">
        <Skeleton className="h-9 w-48" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 8 }, (_, index) => (
          <Skeleton key={index} className="h-28 rounded-lg" />
        ))}
      </div>
      <div className="grid items-stretch gap-4 lg:grid-cols-2">
        <Skeleton className="h-[22rem] rounded-lg" />
        <Skeleton className="h-[22rem] rounded-lg" />
      </div>
      <Skeleton className="h-28 rounded-lg" />
      <span className="sr-only">Loading dashboard</span>
    </div>
  );
}

export function Dashboard() {
  const { data, isLoading, isError, error, isFetching, refetch } = useQuery({
    queryKey: ['dashboard', 'overview'],
    queryFn: dashboard.overview,
    staleTime: 5_000,
    refetchInterval: POLL_INTERVAL_MS,
    refetchOnMount: 'always',
    retry: false,
  });

  if (isLoading) return <DashboardLoading />;

  if (!data) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Dashboard</h1>
          <p className="mt-1 text-sm text-muted-foreground">Publishing operations at a glance.</p>
        </div>
        <Card>
          <CardContent className="flex flex-col items-start gap-4 p-6 sm:flex-row sm:items-center">
            <AlertCircle className="h-6 w-6 shrink-0 text-primary" aria-hidden="true" />
            <div className="flex-1">
              <h2 className="font-semibold">Dashboard could not be loaded</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {error instanceof Error ? error.message : 'Check the connection and try again.'}
              </p>
            </div>
            <Button onClick={() => void refetch()}>Retry</Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const { counts, generation, automations } = data;
  const exclusiveJobs = counts.salePending + counts.saleProcessing + counts.saleFailed;

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Dashboard</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Publishing and generation operations at a glance. Updates every 15 seconds.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs text-muted-foreground" aria-live="polite">
            Updated {formatDistanceToNow(new Date(data.generatedAt), { addSuffix: true })}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void refetch()}
            disabled={isFetching}
            aria-label="Refresh dashboard"
          >
            <RefreshCw className={cn('h-4 w-4', isFetching && 'animate-spin')} aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </header>

      {isError && (
        <div
          role="alert"
          className="flex flex-col gap-3 rounded-lg border border-border bg-muted/30 p-3 text-sm sm:flex-row sm:items-center"
        >
          <AlertCircle className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <p className="flex-1">
            Live refresh failed. Showing the last successful dashboard snapshot.
          </p>
          <Button variant="outline" size="sm" onClick={() => void refetch()}>
            Retry refresh
          </Button>
        </div>
      )}

      <section aria-labelledby="attention-heading" className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 id="attention-heading" className="text-lg font-semibold">
            Needs attention
          </h2>
          {data.oldestPendingSaleAt && (
            <p className="text-xs text-muted-foreground">
              Oldest pending exclusive job{' '}
              {formatDistanceToNow(new Date(data.oldestPendingSaleAt), { addSuffix: true })}
            </p>
          )}
        </div>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <MetricCard
            label="Review"
            value={counts.review}
            detail="Awaiting approval"
            icon={Sparkles}
            href="/review"
          />
          <MetricCard
            label="Uncurated"
            value={counts.uncurated}
            detail="Filter in Drafts to check"
            icon={TriangleAlert}
            href="/draft"
          />
          <MetricCard
            label="Failed"
            value={counts.failed}
            detail="Could not be published"
            icon={AlertCircle}
            href="/failed"
          />
          <MetricCard
            label="Exclusive jobs"
            value={exclusiveJobs}
            detail={`${counts.salePending} pending · ${counts.saleProcessing} processing · ${counts.saleFailed} failed in 24h`}
            icon={ShoppingBag}
            href="/exclusives-queue"
          />
        </div>
      </section>

      <section aria-labelledby="pipeline-heading" className="space-y-3">
        <h2 id="pipeline-heading" className="text-lg font-semibold">
          Pipeline
        </h2>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <MetricCard
            label="Curated drafts"
            value={counts.curatedDrafts}
            detail="Marked as curated"
            icon={CheckCircle2}
            href="/draft"
          />
          <MetricCard
            label="Scheduled"
            value={counts.scheduled}
            detail="Marked for publishing"
            icon={CalendarClock}
            href="/scheduled"
          />
          <MetricCard
            label="Published · 24h"
            value={counts.published24Hours}
            detail="Rolling 24 hours"
            icon={Clock3}
            href="/published"
          />
          <MetricCard
            label="Published · 7d"
            value={counts.published7Days}
            detail="Rolling seven days"
            icon={History}
            href="/published"
          />
        </div>
      </section>

      <section aria-labelledby="generation-heading" className="space-y-3">
        <h2 id="generation-heading" className="text-lg font-semibold">
          Generation
        </h2>
        <div className="grid items-stretch gap-4 lg:grid-cols-2">
          <ActiveRunsCard generation={generation} />
          <ConnectionsCard generation={generation} />
        </div>
      </section>

      <AutomationSummaryCard enabled={automations.enabled} total={automations.total} />
    </div>
  );
}
