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
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { useSearchParams } from 'react-router-dom';
import {
  generation,
  type ComfyConnection,
  type GenerationRecipe,
  type GenerationRecipeDetail,
  type GenerationRecipeInput,
  type GenerationRun,
  type GenerationRunStatus,
} from '@/lib/api/generation';
import { formatNextRun } from '@/lib/automation-utils';
import { serverTimeZone } from '@/lib/timezone';
import { describeSchedule } from '@isekai/shared/schedule';
import { ErrorState } from '@/components/ErrorState';
import {
  ComfyConnectionDialog,
  type ComfyConnectionInput,
} from '@/components/ComfyConnectionDialog';
import { GenerationRecipeDialog } from '@/components/GenerationRecipeDialog';
import { GenerationActiveRuns } from '@/components/GenerationActiveRuns';
import { GenerationRunLogDialog } from '@/components/GenerationRunLogDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/hooks/use-toast';
import {
  Activity,
  CircleAlert,
  Clock3,
  Edit3,
  FileImage,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Server,
  Sparkles,
  Terminal,
  Trash2,
  Wifi,
} from 'lucide-react';

function messageFrom(error: unknown): string {
  return error instanceof Error ? error.message : 'Unexpected error';
}

function recipeInput(recipe: GenerationRecipe, enabled = recipe.enabled): GenerationRecipeInput {
  return {
    name: recipe.name,
    description: recipe.description,
    connectionId: recipe.connectionId,
    enabled,
    triggerMode: recipe.triggerMode,
    outputPolicy: recipe.outputPolicy,
    lowWatermark: recipe.lowWatermark,
    targetStock: recipe.targetStock,
    scheduledQuantity: recipe.scheduledQuantity,
    scheduleTime: recipe.scheduleTime,
    daysOfWeek: recipe.daysOfWeek,
    checkIntervalMinutes: recipe.checkIntervalMinutes,
  };
}

function scheduleLabel({ scheduleTime, daysOfWeek }: GenerationRecipe): string {
  const rule = { type: 'fixed_time', timeOfDay: scheduleTime, daysOfWeek };
  return describeSchedule(rule, serverTimeZone());
}

function ago(date: string): string {
  return formatDistanceToNow(new Date(date), { addSuffix: true });
}

function isOffline(connection: ComfyConnection): boolean {
  return connection.enabled && connection.unreachableSince !== null;
}

function policyLabel(recipe: GenerationRecipe): string {
  if (recipe.triggerMode === 'inventory') {
    return `Every ${recipe.checkIntervalMinutes} min · drafts < ${recipe.lowWatermark} · generate ${recipe.targetStock}`;
  }
  if (recipe.triggerMode === 'scheduled_inventory') {
    return `${scheduleLabel(recipe)} · drafts < ${recipe.lowWatermark} · generate ${recipe.targetStock}`;
  }
  if (recipe.triggerMode === 'scheduled_batch') {
    return `${scheduleLabel(recipe)} · ${recipe.scheduledQuantity} per run`;
  }
  return 'Manual only';
}

const STATUS_VARIANTS: Record<
  GenerationRunStatus,
  'default' | 'secondary' | 'destructive' | 'outline'
> = {
  queued: 'secondary',
  submitted: 'default',
  completed: 'outline',
  failed: 'destructive',
  timed_out: 'destructive',
  cancelled: 'secondary',
};

const HISTORY_PAGE_SIZE = 25;
const GENERATION_TABS = ['generators', 'connections', 'active-runs', 'history'] as const;

export default function GeneratePage() {
  const { toast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get('tab');
  const selectedTab = GENERATION_TABS.includes(requestedTab as (typeof GENERATION_TABS)[number])
    ? requestedTab!
    : 'generators';
  const [connections, setConnections] = useState<ComfyConnection[]>([]);
  const [recipes, setRecipes] = useState<GenerationRecipe[]>([]);
  const [activeRuns, setActiveRuns] = useState<GenerationRun[]>([]);
  const [historyRuns, setHistoryRuns] = useState<GenerationRun[]>([]);
  const [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [availableStock, setAvailableStock] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const hasLoaded = useRef(false);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [recipeDialogOpen, setRecipeDialogOpen] = useState(false);
  const [connectionDialogOpen, setConnectionDialogOpen] = useState(false);
  const [editingRecipe, setEditingRecipe] = useState<GenerationRecipeDetail | null>(null);
  const [editingConnection, setEditingConnection] = useState<ComfyConnection | null>(null);
  const [logRun, setLogRun] = useState<GenerationRun | null>(null);

  const load = useCallback(
    async (showSpinner = false, refreshHistory = false) => {
      if (showSpinner) setLoading(true);
      try {
        const historyRequest = refreshHistory
          ? generation.listRuns({ scope: 'history', limit: HISTORY_PAGE_SIZE })
          : Promise.resolve(null);
        const [connectionResponse, recipeResponse, activeResponse, historyResponse] =
          await Promise.all([
            generation.listConnections(),
            generation.listRecipes(),
            generation.listRuns({ scope: 'active', limit: 100 }),
            historyRequest,
          ]);
        setConnections(connectionResponse.connections);
        setRecipes(recipeResponse.recipes);
        setAvailableStock(recipeResponse.availableStock);
        setActiveRuns(activeResponse.runs);
        if (historyResponse) {
          setHistoryRuns(historyResponse.runs);
          setHistoryCursor(historyResponse.nextCursor);
          setHistoryHasMore(historyResponse.hasMore);
        }
        hasLoaded.current = true;
        setLoadError(null);
      } catch (error) {
        // Nothing to show yet, so the page shows the error instead
        if (!hasLoaded.current) {
          setLoadError(error);
          return;
        }
        toast({
          title: 'Could not load Generation',
          description: messageFrom(error),
          variant: 'destructive',
        });
      } finally {
        if (showSpinner) setLoading(false);
      }
    },
    [toast]
  );

  useEffect(() => {
    void load(true, true);
    const interval = window.setInterval(() => void load(false, !hasLoaded.current), 15_000);
    return () => window.clearInterval(interval);
  }, [load]);

  const refreshHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const response = await generation.listRuns({ scope: 'history', limit: HISTORY_PAGE_SIZE });
      setHistoryRuns(response.runs);
      setHistoryCursor(response.nextCursor);
      setHistoryHasMore(response.hasMore);
    } catch (error) {
      toast({
        title: 'Could not refresh run history',
        description: messageFrom(error),
        variant: 'destructive',
      });
    } finally {
      setHistoryLoading(false);
    }
  }, [toast]);

  async function loadOlderHistory() {
    if (!historyCursor || historyLoading) return;
    setHistoryLoading(true);
    try {
      const response = await generation.listRuns({
        scope: 'history',
        limit: HISTORY_PAGE_SIZE,
        cursor: historyCursor,
      });
      setHistoryRuns((current) => [...current, ...response.runs]);
      setHistoryCursor(response.nextCursor);
      setHistoryHasMore(response.hasMore);
    } catch (error) {
      toast({
        title: 'Could not load older runs',
        description: messageFrom(error),
        variant: 'destructive',
      });
    } finally {
      setHistoryLoading(false);
    }
  }

  async function saveConnection(value: ComfyConnectionInput) {
    setSaving(true);
    try {
      if (editingConnection) await generation.updateConnection(editingConnection.id, value);
      else await generation.createConnection(value);
      setConnectionDialogOpen(false);
      setEditingConnection(null);
      toast({ title: 'Connection saved' });
      await load(false, true);
    } catch (error) {
      toast({
        title: 'Could not save connection',
        description: messageFrom(error),
        variant: 'destructive',
      });
    } finally {
      setSaving(false);
    }
  }

  async function saveRecipe(value: GenerationRecipeInput) {
    setSaving(true);
    try {
      if (editingRecipe) await generation.updateRecipe(editingRecipe.id, value);
      else await generation.createRecipe(value);
      setRecipeDialogOpen(false);
      setEditingRecipe(null);
      toast({ title: 'Generator saved', description: 'The API workflow is now stored in Core.' });
      await load(false, true);
    } catch (error) {
      toast({
        title: 'Could not save generator',
        description: messageFrom(error),
        variant: 'destructive',
      });
    } finally {
      setSaving(false);
    }
  }

  async function toggleRecipe(recipe: GenerationRecipe) {
    setBusyId(recipe.id);
    try {
      await generation.updateRecipe(recipe.id, recipeInput(recipe, !recipe.enabled));
      await load();
    } catch (error) {
      toast({
        title: 'Could not update generator',
        description: messageFrom(error),
        variant: 'destructive',
      });
    } finally {
      setBusyId(null);
    }
  }

  async function editRecipe(recipe: GenerationRecipe) {
    setBusyId(recipe.id);
    try {
      const response = await generation.getRecipe(recipe.id);
      setEditingRecipe(response.recipe);
      setRecipeDialogOpen(true);
    } catch (error) {
      toast({
        title: 'Could not open generator',
        description: messageFrom(error),
        variant: 'destructive',
      });
    } finally {
      setBusyId(null);
    }
  }

  async function resumeRecipe(recipe: GenerationRecipe) {
    setBusyId(recipe.id);
    try {
      await generation.resumeRecipe(recipe.id);
      toast({
        title: 'Generator resumed',
        description: recipe.enabled
          ? 'It runs again on its next check.'
          : 'It is switched off. Switch it on to run it automatically.',
      });
      await load();
    } catch (error) {
      toast({
        title: 'Could not resume generator',
        description: messageFrom(error),
        variant: 'destructive',
      });
    } finally {
      setBusyId(null);
    }
  }

  async function runRecipe(recipe: GenerationRecipe) {
    setBusyId(recipe.id);
    try {
      await generation.runRecipe(recipe.id);
      toast({
        title: 'Generation queued',
        description: `${recipe.name} was sent to the generation worker.`,
      });
      await load(false, true);
    } catch (error) {
      toast({
        title: 'Could not queue generation',
        description: messageFrom(error),
        variant: 'destructive',
      });
    } finally {
      setBusyId(null);
    }
  }

  async function removeRecipe(recipe: GenerationRecipe) {
    if (!window.confirm(`Delete “${recipe.name}” and its run history?`)) return;
    setBusyId(recipe.id);
    try {
      await generation.deleteRecipe(recipe.id);
      toast({ title: 'Generator deleted' });
      await load();
    } catch (error) {
      toast({
        title: 'Could not delete generator',
        description: messageFrom(error),
        variant: 'destructive',
      });
    } finally {
      setBusyId(null);
    }
  }

  async function testConnection(connection: ComfyConnection) {
    setBusyId(connection.id);
    try {
      const result = await generation.testConnection(connection.id);
      toast({ title: 'ComfyUI is reachable', description: `${result.latencyMs} ms from Core.` });
    } catch (error) {
      toast({
        title: 'Connection failed',
        description: messageFrom(error),
        variant: 'destructive',
      });
    } finally {
      // The test also saves whether the server answered
      await load();
      setBusyId(null);
    }
  }

  async function removeConnection(connection: ComfyConnection) {
    if (!window.confirm(`Delete the “${connection.name}” connection?`)) return;
    setBusyId(connection.id);
    try {
      await generation.deleteConnection(connection.id);
      toast({ title: 'Connection deleted' });
      await load();
    } catch (error) {
      toast({
        title: 'Could not delete connection',
        description: messageFrom(error),
        variant: 'destructive',
      });
    } finally {
      setBusyId(null);
    }
  }

  async function retryRun(run: GenerationRun) {
    setBusyId(run.id);
    try {
      await generation.retryRun(run.id);
      toast({ title: 'Run queued again' });
      await load(false, true);
    } catch (error) {
      toast({
        title: 'Could not retry run',
        description: messageFrom(error),
        variant: 'destructive',
      });
    } finally {
      setBusyId(null);
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-80 items-center justify-center">
        <Loader2 className="h-7 w-7 animate-spin text-primary" />
      </div>
    );
  }

  if (loadError) {
    return (
      <ErrorState
        title="Generation could not be loaded"
        error={loadError}
        onRetry={() => load(true, true)}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="mb-2 text-4xl font-bold">
            <span className="text-gradient">Generation</span>
          </h1>
          <p className="text-lg text-muted-foreground">
            Keep Core supplied from a remote ComfyUI machine.
          </p>
        </div>
        <Button
          onClick={() => {
            setEditingRecipe(null);
            setRecipeDialogOpen(true);
          }}
          disabled={connections.length === 0}
        >
          <Plus className="mr-2 h-4 w-4" /> New Generator
        </Button>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <MetricCard
          icon={FileImage}
          label="Publishable drafts"
          value={availableStock}
          detail="Excludes scheduled, locked, Sta.sh-reserved, and fileless drafts"
        />
        <MetricCard icon={Activity} label="Active runs" value={activeRuns.length} />
        <MetricCard
          icon={Server}
          label="ComfyUI servers"
          value={connections.filter((item) => item.enabled).length}
          detail={
            connections.some(isOffline)
              ? `${connections.filter(isOffline).length} offline`
              : undefined
          }
        />
      </div>

      <Tabs
        value={selectedTab}
        onValueChange={(value) => {
          const next = new URLSearchParams(searchParams);
          if (value === 'generators') next.delete('tab');
          else next.set('tab', value);
          setSearchParams(next, { replace: true });
        }}
        className="space-y-4"
      >
        <TabsList>
          <TabsTrigger value="generators">Generators</TabsTrigger>
          <TabsTrigger value="connections">Connections</TabsTrigger>
          <TabsTrigger value="active-runs">Runs</TabsTrigger>
          <TabsTrigger value="history">Run history</TabsTrigger>
        </TabsList>

        <TabsContent value="generators" className="space-y-4">
          {connections.length === 0 ? (
            <EmptyState
              icon={Server}
              title="Connect ComfyUI first"
              description="Add the private URL of the Ubuntu machine that will execute your workflows."
              action="Add connection"
              onAction={() => setConnectionDialogOpen(true)}
            />
          ) : recipes.length === 0 ? (
            <EmptyState
              icon={Sparkles}
              title="No generators yet"
              description="Import a ComfyUI API workflow and choose a manual, scheduled, or draft-stock trigger."
              action="Create generator"
              onAction={() => setRecipeDialogOpen(true)}
            />
          ) : (
            <div className="grid gap-4 lg:grid-cols-2">
              {recipes.map((recipe) => (
                <Card key={recipe.id} className="border-border/60">
                  <CardHeader className="pb-3">
                    <div className="flex items-start justify-between gap-4">
                      <div className="flex gap-3">
                        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-primary/10">
                          <Sparkles className="h-6 w-6 text-primary" />
                        </div>
                        <div>
                          <CardTitle className="text-lg">{recipe.name}</CardTitle>
                          <CardDescription>
                            {recipe.description || recipe.connection.name}
                          </CardDescription>
                        </div>
                      </div>
                      <Switch
                        checked={recipe.enabled}
                        disabled={busyId === recipe.id}
                        onCheckedChange={() => void toggleRecipe(recipe)}
                      />
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="flex flex-wrap gap-2 text-xs">
                      <Badge variant="outline">{policyLabel(recipe)}</Badge>
                      <Badge variant="outline">
                        {recipe.outputPolicy === 'direct_to_draft'
                          ? 'Direct to draft'
                          : 'Review queue'}
                      </Badge>
                      <Badge variant="outline">Workflow v{recipe.workflowVersion}</Badge>
                    </div>
                    {recipe.nextRunAt && (
                      <p className="text-sm text-muted-foreground">
                        Next run: {formatNextRun(recipe.nextRunAt)}
                      </p>
                    )}
                    {recipe.pausedAt ? (
                      <Notice
                        title={`Paused ${ago(recipe.pausedAt)}`}
                        action={
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={busyId === recipe.id}
                            onClick={() => void resumeRecipe(recipe)}
                          >
                            <Play className="mr-2 h-4 w-4" /> Resume
                          </Button>
                        }
                      >
                        {recipe.pauseReason}
                      </Notice>
                    ) : (
                      recipe.nextAttemptAt &&
                      new Date(recipe.nextAttemptAt) > new Date() && (
                        <Notice
                          title={`${recipe.consecutiveFailures === 1 ? 'The last run failed' : `The last ${recipe.consecutiveFailures} runs failed`}, next try ${ago(recipe.nextAttemptAt)}`}
                        >
                          {recipe.runs.find((run) => run.errorMessage)?.errorMessage}
                        </Notice>
                      )
                    )}
                    {isOffline(recipe.connection) && (
                      <Notice title={`${recipe.connection.name} is offline`}>
                        No answer for{' '}
                        {formatDistanceToNow(new Date(recipe.connection.unreachableSince!))}. No new
                        runs start until it is back.
                      </Notice>
                    )}
                    <div className="flex items-center justify-between text-sm text-muted-foreground">
                      <span>{recipe.activeRunCount} active</span>
                      <span>{recipe.connection.name}</span>
                    </div>
                    <div className="flex flex-wrap justify-end gap-2">
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busyId === recipe.id}
                        onClick={() => void editRecipe(recipe)}
                      >
                        <Edit3 className="mr-2 h-4 w-4" /> Edit
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => void removeRecipe(recipe)}>
                        <Trash2 className="mr-2 h-4 w-4" /> Delete
                      </Button>
                      <Button
                        size="sm"
                        disabled={busyId === recipe.id || !recipe.connection.enabled}
                        onClick={() => void runRecipe(recipe)}
                      >
                        {busyId === recipe.id ? (
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        ) : (
                          <Play className="mr-2 h-4 w-4" />
                        )}{' '}
                        Generate now
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="connections" className="space-y-4">
          <div className="grid items-stretch gap-4 lg:grid-cols-2">
            {connections.map((connection) => (
              <Card key={connection.id} className="flex min-h-56 flex-col">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-lg">
                    <Wifi className="h-5 w-5 text-primary" /> {connection.name}
                  </CardTitle>
                  <CardDescription className="break-all font-mono">
                    {connection.baseUrl}
                  </CardDescription>
                </CardHeader>
                <CardContent className="mt-auto flex flex-wrap items-end justify-between gap-4">
                  <div className="min-w-0 space-y-1 text-sm text-muted-foreground">
                    <ConnectionHealth connection={connection} />
                    <p>
                      {connection._count?.recipes ?? 0} generator(s) ·{' '}
                      {connection.enabled ? 'enabled' : 'disabled'}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busyId === connection.id}
                      onClick={() => void testConnection(connection)}
                    >
                      {busyId === connection.id ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : (
                        <RefreshCw className="mr-2 h-4 w-4" />
                      )}{' '}
                      Test
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setEditingConnection(connection);
                        setConnectionDialogOpen(true);
                      }}
                    >
                      <Edit3 className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => void removeConnection(connection)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
            <button
              type="button"
              className="flex min-h-56 flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border bg-card/30 text-muted-foreground transition-colors hover:border-primary/60 hover:bg-primary/5 hover:text-primary"
              onClick={() => {
                setEditingConnection(null);
                setConnectionDialogOpen(true);
              }}
            >
              <span className="flex h-12 w-12 items-center justify-center rounded-full border border-dashed">
                <Plus className="h-5 w-5" />
              </span>
              <span className="font-medium">Add connection</span>
            </button>
          </div>
        </TabsContent>

        <TabsContent value="active-runs">
          <GenerationActiveRuns runs={activeRuns} onViewDetails={setLogRun} />
        </TabsContent>

        <TabsContent value="history">
          <RunHistory
            runs={historyRuns}
            busyId={busyId}
            hasMore={historyHasMore}
            loading={historyLoading}
            onRetry={retryRun}
            onViewLog={setLogRun}
            onRefresh={refreshHistory}
            onLoadMore={loadOlderHistory}
          />
        </TabsContent>
      </Tabs>

      <GenerationRecipeDialog
        open={recipeDialogOpen}
        recipe={editingRecipe}
        connections={connections}
        saving={saving}
        onOpenChange={setRecipeDialogOpen}
        onSave={saveRecipe}
      />
      <ComfyConnectionDialog
        open={connectionDialogOpen}
        connection={editingConnection}
        saving={saving}
        onOpenChange={setConnectionDialogOpen}
        onSave={saveConnection}
      />
      <GenerationRunLogDialog
        run={logRun}
        open={logRun !== null}
        onOpenChange={(open) => {
          if (!open) setLogRun(null);
        }}
      />
    </div>
  );
}

function MetricCard({
  icon: Icon,
  label,
  value,
  detail,
}: {
  icon: typeof Sparkles;
  label: string;
  value: number;
  detail?: string;
}) {
  return (
    <Card>
      <CardContent className="flex items-center gap-4 p-5">
        <div className="rounded-lg bg-primary/10 p-2">
          <Icon className="h-5 w-5 text-primary" />
        </div>
        <div>
          <p className="text-2xl font-semibold">{value}</p>
          <p className="text-sm text-muted-foreground">{label}</p>
          {detail && <p className="mt-1 text-xs text-muted-foreground">{detail}</p>}
        </div>
      </CardContent>
    </Card>
  );
}

function Notice({
  title,
  action,
  children,
}: {
  title: string;
  action?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div
      role="status"
      className="flex flex-col gap-3 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm sm:flex-row sm:items-center"
    >
      <CircleAlert className="hidden h-4 w-4 shrink-0 text-destructive sm:block" />
      <div className="min-w-0 flex-1">
        <p className="font-medium">{title}</p>
        {children && <p className="mt-1 break-words text-muted-foreground">{children}</p>}
      </div>
      {action}
    </div>
  );
}

function ConnectionHealth({ connection }: { connection: ComfyConnection }) {
  if (!connection.enabled) return null;
  if (connection.unreachableSince) {
    return (
      <>
        <p className="font-medium text-destructive">
          Offline, no answer for {formatDistanceToNow(new Date(connection.unreachableSince))}
        </p>
        <p className="break-words">
          {connection.lastError}
          {connection.lastOkAt ? ` · last answered ${ago(connection.lastOkAt)}` : ''}
        </p>
      </>
    );
  }
  return (
    <p>
      {connection.lastOkAt ? `Online, answered ${ago(connection.lastOkAt)}` : 'Not checked yet'}
    </p>
  );
}

function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  onAction,
}: {
  icon: typeof Sparkles;
  title: string;
  description: string;
  action?: string;
  onAction?: () => void;
}) {
  return (
    <Card>
      <CardContent className="py-16 text-center">
        <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-primary/10">
          <Icon className="h-7 w-7 text-primary" />
        </div>
        <h3 className="mb-2 text-lg font-semibold">{title}</h3>
        <p className="mx-auto mb-5 max-w-md text-sm text-muted-foreground">{description}</p>
        {action && onAction && <Button onClick={onAction}>{action}</Button>}
      </CardContent>
    </Card>
  );
}

function RunHistory({
  runs,
  busyId,
  hasMore,
  loading,
  onRetry,
  onViewLog,
  onRefresh,
  onLoadMore,
}: {
  runs: GenerationRun[];
  busyId: string | null;
  hasMore: boolean;
  loading: boolean;
  onRetry: (run: GenerationRun) => Promise<void>;
  onViewLog: (run: GenerationRun) => void;
  onRefresh: () => Promise<void>;
  onLoadMore: () => Promise<void>;
}) {
  if (runs.length === 0)
    return (
      <EmptyState
        icon={Clock3}
        title="No generation runs"
        description="Run history will appear after Core queues your first workflow."
        action="Refresh"
        onAction={() => void onRefresh()}
      />
    );
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle>Run history</CardTitle>
            <CardDescription>
              Showing {runs.length} Core-to-ComfyUI dispatch and upload results.
            </CardDescription>
          </div>
          <Button variant="outline" size="sm" disabled={loading} onClick={() => void onRefresh()}>
            {loading ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="mr-2 h-4 w-4" />
            )}
            Refresh
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {runs.map((run) => (
          <div
            key={run.id}
            className="flex flex-col justify-between gap-3 rounded-lg border p-3 sm:flex-row sm:items-center"
          >
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{run.recipe?.name ?? 'Generator'}</span>
                <Badge variant={STATUS_VARIANTS[run.status]}>{run.status.replace('_', ' ')}</Badge>
                <span className="text-xs text-muted-foreground">
                  v{run.workflowVersion} · {run.trigger}
                  {run.attempt > 1 ? ` · try ${run.attempt}` : ''}
                </span>
              </div>
              <p className="mt-1 truncate text-xs text-muted-foreground">
                {run.errorMessage || run.deviation?.title || run.comfyPromptId || run.id}
              </p>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => onViewLog(run)}>
                <Terminal className="mr-2 h-4 w-4" /> Details
              </Button>
              {(run.status === 'failed' || run.status === 'timed_out') && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busyId === run.id}
                  onClick={() => void onRetry(run)}
                >
                  {busyId === run.id ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <CircleAlert className="mr-2 h-4 w-4" />
                  )}{' '}
                  Retry
                </Button>
              )}
            </div>
          </div>
        ))}
        {hasMore && (
          <div className="flex justify-center pt-2">
            <Button variant="outline" disabled={loading} onClick={() => void onLoadMore()}>
              {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Load older runs
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
