/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { useMemo } from 'react';
import type { GenerationRun } from '@/lib/api/generation';
import { ComfyServerLog } from '@/components/ComfyServerLog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Activity, Server, Terminal } from 'lucide-react';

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

function ServerRunCard({
  group,
  onViewDetails,
}: {
  group: ActiveRunGroup;
  onViewDetails: (run: GenerationRun) => void;
}) {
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

        <ComfyServerLog
          connectionId={group.id}
          connectionName={group.name}
          heightClassName="h-80"
        />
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
