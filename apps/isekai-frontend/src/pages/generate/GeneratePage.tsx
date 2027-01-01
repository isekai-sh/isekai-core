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

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  generation,
  type ComfyConnection,
  type GenerationRecipe,
  type GenerationRecipeDetail,
  type GenerationRecipeInput,
  type GenerationRun,
} from '@/lib/api/generation';
import { ErrorState } from '@/components/ErrorState';
import { EmptyState } from '@/components/shared/EmptyState';
import { ListSkeleton } from '@/components/shared/ListSkeleton';
import { MoreMenu } from '@/components/shared/MoreMenu';
import { notify } from '@/components/shared/notify';
import { PageHeader } from '@/components/shared/PageHeader';
import { TimeText } from '@/components/shared/TimeText';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { errorText } from '@/lib/request';
import { ConfirmDanger } from '../settings/ConfirmDanger';
import { Section } from '../settings/Section';
import { ComfyConnectionDialog, type ComfyConnectionInput } from './ComfyConnectionDialog';
import { ComfyServerLog } from './ComfyServerLog';
import { GenerationActiveRuns } from './GenerationActiveRuns';
import { GenerationRecipeDialog } from './GenerationRecipeDialog';
import { GenerationRunLogDialog } from './GenerationRunLogDialog';
import { recipeSentence, statusText } from './run-words';

const HISTORY_PAGE_SIZE = 25;
const KEY = ['generation'] as const;
const CONNECTIONS = [...KEY, 'connections'];
const RECIPES = [...KEY, 'recipes'];
const ACTIVE = [...KEY, 'runs', 'active'];
const HISTORY = [...KEY, 'runs', 'history'];
const buttonClass = 'min-h-11 lg:min-h-9';

const isOffline = (connection: ComfyConnection) =>
  connection.enabled && connection.unreachableSince !== null;

function recipeInput(recipe: GenerationRecipe, enabled: boolean): GenerationRecipeInput {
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

function Problem({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <li className="flex flex-wrap items-center gap-3 rounded-lg border border-warning/50 p-3 text-sm">
      <div className="min-w-0 flex-1 basis-56">
        <p className="break-words font-medium">{title}</p>
        {children && <p className="break-words text-muted-foreground">{children}</p>}
      </div>
      {action}
    </li>
  );
}

/** `isNeeded`: a generator that is on uses it. Without one, a server that is off is no problem. */
function ServerHealth({
  connection,
  isNeeded,
}: {
  connection: ComfyConnection;
  isNeeded: boolean;
}) {
  if (!connection.enabled) return <>Switched off</>;
  if (connection.unreachableSince) {
    return (
      <span className={isNeeded ? 'text-danger' : undefined}>
        Offline since <TimeText at={connection.unreachableSince} />
      </span>
    );
  }
  return connection.lastOkAt ? (
    <>
      Online, answered <TimeText at={connection.lastOkAt} />
    </>
  ) : (
    <>Not checked yet</>
  );
}

export default function GeneratePage() {
  const client = useQueryClient();
  const connections = useQuery({
    queryKey: CONNECTIONS,
    queryFn: generation.listConnections,
    staleTime: 0,
    refetchInterval: 15_000,
  });
  const recipes = useQuery({
    queryKey: RECIPES,
    queryFn: generation.listRecipes,
    staleTime: 0,
    refetchInterval: 15_000,
  });
  const active = useQuery({
    queryKey: ACTIVE,
    queryFn: () => generation.listRuns({ scope: 'active', limit: 100 }),
    staleTime: 0,
    refetchInterval: 10_000,
  });
  const history = useInfiniteQuery({
    queryKey: HISTORY,
    queryFn: ({ pageParam }) =>
      generation.listRuns({ scope: 'history', limit: HISTORY_PAGE_SIZE, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => (page.hasMore ? (page.nextCursor ?? undefined) : undefined),
    staleTime: 0,
    refetchInterval: 30_000,
  });

  const [editingRecipe, setEditingRecipe] = useState<GenerationRecipeDetail | 'new' | null>(null);
  const [editingServer, setEditingServer] = useState<ComfyConnection | 'new' | null>(null);
  const [removing, setRemoving] = useState<{
    title: string;
    text: string;
    run(): Promise<unknown>;
  } | null>(null);
  const [logRun, setLogRun] = useState<GenerationRun | null>(null);
  const [shownLog, setShownLog] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const refresh = () => client.invalidateQueries({ queryKey: KEY });

  // A run that is no longer active has moved to the history (M24)
  const activeIds = useRef<string[]>([]);
  useEffect(() => {
    if (!active.data) return;
    const now = active.data.runs.map(({ id }) => id);
    const hasEnded = activeIds.current.some((id) => !now.includes(id));
    activeIds.current = now;
    if (hasEnded) {
      void client.invalidateQueries({ queryKey: HISTORY });
      void client.invalidateQueries({ queryKey: RECIPES });
    }
  }, [active.data, client]);

  /** One action on a generator, server or run. Says why if it fails. */
  const act = async (id: string, work: () => Promise<unknown>, done?: string) => {
    setBusyId(id);
    try {
      await work();
      if (done) notify(done);
    } catch (error) {
      notify(errorText(error), { tone: 'error' });
    }
    await refresh();
    setBusyId(null);
  };

  const save = async (work: () => Promise<unknown>, done: string, close: () => void) => {
    setSaving(true);
    try {
      await work();
      close();
      notify(done);
      await refresh();
    } catch (error) {
      notify(errorText(error), { tone: 'error' });
    }
    setSaving(false);
  };

  const editRecipe = async (recipe: GenerationRecipe) => {
    setBusyId(recipe.id);
    try {
      setEditingRecipe((await generation.getRecipe(recipe.id)).recipe);
    } catch (error) {
      notify(errorText(error), { tone: 'error' });
    }
    setBusyId(null);
  };

  const error = connections.error ?? recipes.error ?? active.error ?? history.error;
  const isLoaded = connections.data && recipes.data && active.data && history.data;
  if (!isLoaded) {
    return (
      <>
        <PageHeader title="Generate" />
        {error ? (
          <ErrorState
            title="Generate could not be loaded"
            error={error}
            onRetry={() =>
              Promise.all([connections, recipes, active, history].map((query) => query.refetch()))
            }
          />
        ) : (
          <ListSkeleton kind="rows" count={4} />
        )}
      </>
    );
  }

  const servers = connections.data.connections;
  const generators = recipes.data.recipes;
  const running = active.data.runs;
  const runs = history.data.pages.flatMap((page) => page.runs);
  // What is switched off is no problem, also if it stopped after one
  const on = generators.filter((recipe) => recipe.enabled);
  const isNeeded = (server: ComfyConnection) =>
    on.some(({ connectionId }) => connectionId === server.id);
  const paused = on.filter((recipe) => recipe.pausedAt);
  const retrying = on.filter(
    (recipe) =>
      !recipe.pausedAt && recipe.nextAttemptAt && new Date(recipe.nextAttemptAt) > new Date()
  );
  const offline = servers.filter((server) => isOffline(server) && isNeeded(server));

  const resume = (recipe: GenerationRecipe) => (
    <Button
      variant="outline"
      className={buttonClass}
      aria-label={`Resume ${recipe.name}`}
      disabled={busyId === recipe.id}
      onClick={() =>
        void act(recipe.id, () => generation.resumeRecipe(recipe.id), `${recipe.name} runs again`)
      }
    >
      Resume
    </Button>
  );

  return (
    <div className="space-y-4">
      <PageHeader
        title="Generate"
        action={
          servers.length > 0 ? (
            <Button className={buttonClass} onClick={() => setEditingRecipe('new')}>
              New generator
            </Button>
          ) : undefined
        }
      />
      {error && (
        <p role="status" className="text-sm text-warning">
          This could not be refreshed: {errorText(error)}
        </p>
      )}

      {paused.length + retrying.length + offline.length > 0 && (
        <ul aria-label="Problems" className="space-y-2">
          {offline.map((server) => (
            <Problem key={server.id} title={`${server.name} is offline`}>
              No answer since <TimeText at={server.unreachableSince!} />
              {server.lastError && `: ${server.lastError}`}. Nothing is generated there until it
              answers.
            </Problem>
          ))}
          {paused.map((recipe) => (
            <Problem key={recipe.id} title={`${recipe.name} is paused`} action={resume(recipe)}>
              {recipe.pauseReason}
            </Problem>
          ))}
          {retrying.map((recipe) => (
            <Problem
              key={recipe.id}
              title={`${recipe.name}: ${recipe.consecutiveFailures === 1 ? 'the last run failed' : `the last ${recipe.consecutiveFailures} runs failed`}`}
            >
              Next try <TimeText at={recipe.nextAttemptAt!} />.{' '}
              {recipe.runs.find((run) => run.errorMessage)?.errorMessage}
            </Problem>
          ))}
        </ul>
      )}

      {servers.length === 0 ? (
        <EmptyState
          title="Let this server run ComfyUI for you"
          text="Add the address of your ComfyUI server. To send images from ComfyUI yourself, use Settings, Connections."
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button className={buttonClass} onClick={() => setEditingServer('new')}>
                Add ComfyUI server
              </Button>
              <Button variant="outline" className={buttonClass} asChild>
                <Link to="/settings/connections">Settings, Connections</Link>
              </Button>
            </div>
          }
        />
      ) : (
        <>
          <Section
            title="Generators"
            text={`${recipes.data.availableStock.toLocaleString('en-US')} Ready images can be published.`}
          >
            {generators.length === 0 ? (
              <EmptyState
                title="No generator yet"
                text="A generator is a ComfyUI workflow and when to run it."
                action={
                  <Button
                    variant="outline"
                    className={buttonClass}
                    onClick={() => setEditingRecipe('new')}
                  >
                    Create a generator
                  </Button>
                }
              />
            ) : (
              <ul aria-label="Generators" className="divide-y">
                {generators.map((recipe) => (
                  <li key={recipe.id} className="space-y-2 py-3 first:pt-0 last:pb-0">
                    <div className="flex items-start gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="break-words text-sm font-medium">{recipe.name}</p>
                        <p className="text-sm text-muted-foreground">{recipeSentence(recipe)}</p>
                        <p className="text-sm text-muted-foreground">
                          {recipe.connection.name}
                          {!recipe.enabled ? null : recipe.pausedAt ? (
                            ' · Paused'
                          ) : recipe.nextRunAt ? (
                            <>
                              {' · next '}
                              <TimeText at={recipe.nextRunAt} />
                            </>
                          ) : null}
                          {recipe.activeRunCount > 0 && ` · ${recipe.activeRunCount} running`}
                        </p>
                      </div>
                      <label className="flex shrink-0 items-center gap-2 text-sm">
                        <span aria-hidden="true">{recipe.enabled ? 'On' : 'Off'}</span>
                        <Switch
                          aria-label={`${recipe.name} switched on`}
                          checked={recipe.enabled}
                          disabled={busyId === recipe.id}
                          onCheckedChange={(on) =>
                            void act(recipe.id, () =>
                              generation.updateRecipe(recipe.id, recipeInput(recipe, on))
                            )
                          }
                        />
                      </label>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="outline"
                        className={buttonClass}
                        aria-label={`Generate now with ${recipe.name}`}
                        disabled={busyId === recipe.id || !recipe.connection.enabled}
                        onClick={() =>
                          void act(
                            recipe.id,
                            () => generation.runRecipe(recipe.id),
                            `Started ${recipe.name}`
                          )
                        }
                      >
                        Generate now
                      </Button>
                      <MoreMenu
                        label={`More for ${recipe.name}`}
                        items={[
                          { label: 'Edit', onClick: () => void editRecipe(recipe) },
                          {
                            label: 'Delete',
                            danger: true,
                            onClick: () =>
                              setRemoving({
                                title: `Delete "${recipe.name}"?`,
                                text: 'The generator and its run history are deleted. Images it made stay.',
                                run: () => generation.deleteRecipe(recipe.id),
                              }),
                          },
                        ]}
                      />
                      {!recipe.connection.enabled && (
                        <p className="self-center text-sm text-muted-foreground">
                          Its server is off.
                        </p>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section
            title="ComfyUI servers"
            action={
              <Button
                variant="outline"
                className={buttonClass}
                onClick={() => setEditingServer('new')}
              >
                Add ComfyUI server
              </Button>
            }
          >
            <ul aria-label="ComfyUI servers" className="divide-y">
              {servers.map((server) => (
                <li key={server.id} className="space-y-2 py-3 first:pt-0 last:pb-0">
                  <div>
                    <p className="break-words text-sm font-medium">{server.name}</p>
                    <p className="break-all font-mono text-xs text-muted-foreground">
                      {server.baseUrl}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      <ServerHealth connection={server} isNeeded={isNeeded(server)} />
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      className={buttonClass}
                      aria-label={`Test ${server.name}`}
                      disabled={busyId === server.id}
                      onClick={() =>
                        // The test also saves whether the server answered
                        void act(server.id, async () => {
                          const { latencyMs } = await generation.testConnection(server.id);
                          notify(`${server.name} answers in ${latencyMs} ms`);
                        })
                      }
                    >
                      Test
                    </Button>
                    <MoreMenu
                      label={`More for ${server.name}`}
                      items={[
                        {
                          label: shownLog === server.id ? 'Hide log' : 'Live log',
                          onClick: () => setShownLog(shownLog === server.id ? null : server.id),
                        },
                        { label: 'Edit', onClick: () => setEditingServer(server) },
                        {
                          label: 'Delete',
                          danger: true,
                          onClick: () =>
                            setRemoving({
                              title: `Delete "${server.name}"?`,
                              text: 'Isekai forgets this server. Delete or move its generators first.',
                              run: () => generation.deleteConnection(server.id),
                            }),
                        },
                      ]}
                    />
                  </div>
                  {shownLog === server.id && (
                    <ComfyServerLog connectionId={server.id} connectionName={server.name} />
                  )}
                </li>
              ))}
            </ul>
          </Section>
        </>
      )}

      {running.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-base font-semibold">Running now</h2>
          <GenerationActiveRuns runs={running} onViewDetails={setLogRun} />
        </section>
      )}

      {servers.length > 0 && (
        <Section title="History">
          {runs.length === 0 ? (
            <p className="text-sm text-muted-foreground">No run has finished yet.</p>
          ) : (
            <ul aria-label="History" className="divide-y">
              {runs.map((run) => {
                const isBad = run.status === 'failed' || run.status === 'timed_out';
                return (
                  <li
                    key={run.id}
                    className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0 flex-1 basis-52">
                      <p className="break-words text-sm font-medium">
                        {run.recipe?.name ?? 'Generator'}
                      </p>
                      <p className="break-words text-sm text-muted-foreground">
                        <TimeText at={run.completedAt ?? run.createdAt} />
                        {' · '}
                        <span className={isBad ? 'text-danger' : undefined}>
                          {statusText(run.status)}
                        </span>
                        {run.attempt > 1 && ` · try ${run.attempt}`}
                        {(run.errorMessage || run.deviation?.title) &&
                          ` · ${run.errorMessage || run.deviation?.title}`}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <Button
                        variant="ghost"
                        className={buttonClass}
                        onClick={() => setLogRun(run)}
                      >
                        Details
                      </Button>
                      {isBad && (
                        <Button
                          variant="outline"
                          className={buttonClass}
                          disabled={busyId === run.id}
                          onClick={() =>
                            void act(run.id, () => generation.retryRun(run.id), 'Started again')
                          }
                        >
                          Retry
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {history.hasNextPage && (
            <Button
              variant="outline"
              disabled={history.isFetchingNextPage}
              onClick={() => void history.fetchNextPage()}
            >
              Show older
            </Button>
          )}
        </Section>
      )}

      <GenerationRecipeDialog
        open={editingRecipe !== null}
        recipe={editingRecipe === 'new' ? null : editingRecipe}
        connections={servers}
        saving={saving}
        onOpenChange={(open) => !open && setEditingRecipe(null)}
        onSave={(value) =>
          save(
            () =>
              editingRecipe && editingRecipe !== 'new'
                ? generation.updateRecipe(editingRecipe.id, value)
                : generation.createRecipe(value),
            'Generator saved',
            () => setEditingRecipe(null)
          )
        }
      />
      <ComfyConnectionDialog
        open={editingServer !== null}
        connection={editingServer === 'new' ? null : editingServer}
        saving={saving}
        onOpenChange={(open) => !open && setEditingServer(null)}
        onSave={(value: ComfyConnectionInput) =>
          save(
            () =>
              editingServer && editingServer !== 'new'
                ? generation.updateConnection(editingServer.id, value)
                : generation.createConnection(value),
            'Server saved',
            () => setEditingServer(null)
          )
        }
      />
      {/* A new window per run, so that it never shows the report of another one (FL9) */}
      <GenerationRunLogDialog
        key={logRun?.id ?? 'none'}
        run={logRun}
        open={logRun !== null}
        onOpenChange={(open) => !open && setLogRun(null)}
      />
      {removing && (
        <ConfirmDanger
          title={removing.title}
          confirmLabel="Delete"
          onConfirm={() => removing.run().then(refresh)}
          onClose={() => setRemoving(null)}
        >
          {removing.text}
        </ConfirmDanger>
      )}
    </div>
  );
}
