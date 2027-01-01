/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import type { GenerationRun } from '@/lib/api/generation';
import { TimeText } from '@/components/shared/TimeText';
import { Button } from '@/components/ui/button';
import { statusText } from './run-words';

/** What ComfyUI is working on, or will be. */
export function GenerationActiveRuns({
  runs,
  onViewDetails,
}: {
  runs: GenerationRun[];
  onViewDetails: (run: GenerationRun) => void;
}) {
  return (
    <ul aria-label="Running now" className="divide-y rounded-lg border bg-card px-4">
      {runs.map((run) => (
        <li key={run.id} className="flex flex-wrap items-center gap-3 py-3">
          <div className="min-w-0 flex-1 basis-48">
            <p className="break-words text-sm font-medium">{run.recipe?.name ?? 'Generator'}</p>
            <p className="text-sm text-muted-foreground">
              {statusText(run.status)}
              {run.recipe?.connection && ` on ${run.recipe.connection.name}`} · started{' '}
              <TimeText at={run.createdAt} />
            </p>
          </div>
          <Button
            variant="outline"
            className="min-h-11 lg:min-h-9"
            onClick={() => onViewDetails(run)}
          >
            Details
          </Button>
        </li>
      ))}
    </ul>
  );
}
