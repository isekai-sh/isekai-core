/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { generation, type GenerationRun, type GenerationRunReport } from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Activity, Loader2, Server, Terminal } from 'lucide-react';

interface ActiveRunGroup {
  id: string;
  name: string;
  runs: GenerationRun[];
}

function groupByConnection(runs: GenerationRun[]): ActiveRunGroup[] {
  const groups = new Map<string, ActiveRunGroup>();
  for (const run of runs) {
    const connection = run.recipe?.connection;
    const id = connection?.id ?? `unknown-${run.recipeId}`;
    const group = groups.get(id) ?? {
      id,
      name: connection?.name ?? 'ComfyUI server',
      runs: [],
    };
    group.runs.push(run);
    groups.set(id, group);
  }
  return [...groups.values()];
}

function messageFrom(error: unknown): string {
  return error instanceof Error ? error.message : 'Could not read ComfyUI logs';
}

function ServerRunCard({
  group,
  onViewDetails,
}: {
  group: ActiveRunGroup;
  onViewDetails: (run: GenerationRun) => void;
}) {
  const representativeRun = group.runs[0];
  const [report, setReport] = useState<GenerationRunReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const terminalRef = useRef<HTMLPreElement>(null);

  const load = useCallback(async () => {
    try {
      const response = await generation.getRunReport(representativeRun.id);
      setReport(response.report);
      setError(null);
    } catch (loadError) {
      setError(messageFrom(loadError));
    }
  }, [representativeRun.id]);

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    const poll = async () => {
      await load();
      if (!stopped) timer = window.setTimeout(() => void poll(), 1_000);
    };
    void poll();
    return () => {
      stopped = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [load]);

  const terminalText = useMemo(
    () =>
      report?.logs.entries
        .slice(-100)
        .map((entry) => {
          const time = entry.timestamp?.slice(11, 19) ?? '--:--:--';
          return `[${time}] ${entry.message.replace(/\n+$/g, '')}`;
        })
        .join('\n') ?? '',
    [report?.logs.entries]
  );

  useEffect(() => {
    if (terminalRef.current) terminalRef.current.scrollTop = terminalRef.current.scrollHeight;
  }, [terminalText]);

  const visibleRuns = group.runs.slice(0, 5);

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Server className="h-5 w-5 text-primary" /> {group.name}
            </CardTitle>
            <CardDescription>
              {group.runs.length} active {group.runs.length === 1 ? 'run' : 'runs'}
            </CardDescription>
          </div>
          <div className="flex gap-2">
            <Badge variant="secondary">
              {group.runs.filter((run) => run.status === 'queued').length} queued
            </Badge>
            <Badge>{group.runs.filter((run) => run.status === 'submitted').length} submitted</Badge>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          {visibleRuns.map((run) => (
            <div
              key={run.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3 py-2"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="truncate text-sm font-medium">
                    {run.recipe?.name ?? 'Generator'}
                  </span>
                  <Badge variant={run.status === 'submitted' ? 'default' : 'secondary'}>
                    {run.status}
                  </Badge>
                </div>
                <p className="mt-1 truncate font-mono text-xs text-muted-foreground">{run.id}</p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => onViewDetails(run)}>
                <Terminal className="mr-2 h-4 w-4" /> Details
              </Button>
            </div>
          ))}
          {group.runs.length > visibleRuns.length && (
            <p className="px-1 text-xs text-muted-foreground">
              +{group.runs.length - visibleRuns.length} more active runs on this server
            </p>
          )}
        </div>

        <section className="overflow-hidden rounded-lg border bg-black/60">
          <div className="flex items-center justify-between border-b border-white/10 px-3 py-2">
            <div className="flex items-center gap-2 text-xs font-medium text-white/80">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
              </span>
              Live ComfyUI server log
            </div>
            <span className="text-xs text-white/40">refreshes every second</span>
          </div>
          {error ? (
            <div className="p-4 text-sm text-red-300">{error}</div>
          ) : !report ? (
            <div className="flex h-48 items-center justify-center text-sm text-white/60">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Connecting to log stream…
            </div>
          ) : report.logs.available ? (
            <pre
              ref={terminalRef}
              className="h-80 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-xs leading-5 text-emerald-100/80"
            >
              {terminalText || 'Waiting for ComfyUI log output…'}
            </pre>
          ) : (
            <div className="p-4 text-sm text-white/60">
              ComfyUI log stream unavailable
              {report.logs.errorMessage ? `: ${report.logs.errorMessage}` : '.'}
            </div>
          )}
        </section>
      </CardContent>
    </Card>
  );
}

export function GenerationActiveRuns({
  runs,
  onViewDetails,
}: {
  runs: GenerationRun[];
  onViewDetails: (run: GenerationRun) => void;
}) {
  const groups = useMemo(() => groupByConnection(runs), [runs]);

  if (groups.length === 0) {
    return (
      <Card>
        <CardContent className="py-16 text-center">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-primary/10">
            <Activity className="h-7 w-7 text-primary" />
          </div>
          <h3 className="mb-2 text-lg font-semibold">No active runs</h3>
          <p className="text-sm text-muted-foreground">
            Live ComfyUI streams appear here while workflows are queued or running.
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      {groups.map((group) => (
        <ServerRunCard key={group.id} group={group} onViewDetails={onViewDetails} />
      ))}
    </div>
  );
}
