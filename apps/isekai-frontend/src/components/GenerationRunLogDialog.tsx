/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { useCallback, useEffect, useState } from 'react';
import {
  generation,
  type GenerationRun,
  type GenerationRunEvent,
  type GenerationRunReport,
} from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  CheckCircle2,
  CircleAlert,
  Clock3,
  Loader2,
  Play,
  RefreshCw,
  Terminal,
  Zap,
} from 'lucide-react';

function messageFrom(error: unknown): string {
  return error instanceof Error ? error.message : 'Unexpected error';
}

function eventIcon(event: GenerationRunEvent) {
  if (event.type === 'failed' || event.type === 'interrupted') return CircleAlert;
  if (event.type === 'completed') return CheckCircle2;
  if (event.type === 'started') return Play;
  if (event.type === 'cached') return Zap;
  return Clock3;
}

function timeLabel(value: string | null): string {
  if (!value) return 'Now';
  return new Date(value).toLocaleString();
}

function stateLabel(report: GenerationRunReport): string {
  if (report.state === 'not_submitted') return 'Core queue';
  if (report.state === 'not_found') return 'Not found';
  return report.state;
}

export function GenerationRunLogDialog({
  run,
  open,
  onOpenChange,
}: {
  run: GenerationRun | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [report, setReport] = useState<GenerationRunReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!run) return;
    setLoading(true);
    try {
      const response = await generation.getRunReport(run.id);
      setReport(response.report);
      setError(null);
    } catch (loadError) {
      setError(messageFrom(loadError));
    } finally {
      setLoading(false);
    }
  }, [run]);

  useEffect(() => {
    if (!open || !run) return;
    setReport(null);
    setError(null);
    void load();
  }, [open, run, load]);

  useEffect(() => {
    if (!open || !run) return;
    const active =
      !report ||
      report.state === 'not_submitted' ||
      report.state === 'pending' ||
      report.state === 'running';
    if (!active) return;
    const interval = window.setInterval(() => void load(), 3_000);
    return () => window.clearInterval(interval);
  }, [open, run, report, load]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-hidden">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Terminal className="h-5 w-5 text-primary" />
            {run?.recipe?.name ?? 'Generation'} run log
          </DialogTitle>
          <DialogDescription>
            Queue and execution events reported directly by ComfyUI.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/30 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              variant={
                report?.state === 'failed'
                  ? 'destructive'
                  : report?.state === 'completed'
                    ? 'outline'
                    : 'default'
              }
            >
              {report ? stateLabel(report) : (run?.status ?? 'loading')}
            </Badge>
            {report?.queuePosition && (
              <span className="text-sm text-muted-foreground">
                Queue position {report.queuePosition}
              </span>
            )}
            {report && (
              <span className="text-sm text-muted-foreground">{report.connectionName}</span>
            )}
          </div>
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            {loading ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="mr-2 h-4 w-4" />
            )}
            Refresh
          </Button>
        </div>

        <div className="break-all font-mono text-xs text-muted-foreground">
          Prompt: {report?.promptId ?? run?.comfyPromptId ?? 'Not submitted yet'}
        </div>

        <ScrollArea className="h-[52vh] pr-4">
          {error ? (
            <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">
              {error}
            </div>
          ) : !report ? (
            <div className="flex h-40 items-center justify-center text-muted-foreground">
              <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Reading ComfyUI…
            </div>
          ) : report.events.length === 0 ? (
            <div className="rounded-lg border p-4 text-sm text-muted-foreground">
              ComfyUI no longer has execution history for this prompt.
            </div>
          ) : (
            <div className="space-y-3">
              {report.events.map((event, index) => {
                const Icon = eventIcon(event);
                return (
                  <div
                    key={`${event.type}-${event.timestamp ?? index}`}
                    className="rounded-lg border p-3"
                  >
                    <div className="flex items-start gap-3">
                      <Icon
                        className={`mt-0.5 h-4 w-4 shrink-0 ${
                          event.type === 'failed' || event.type === 'interrupted'
                            ? 'text-destructive'
                            : 'text-primary'
                        }`}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="break-words text-sm font-medium">{event.message}</p>
                          <span className="text-xs text-muted-foreground">
                            {timeLabel(event.timestamp)}
                          </span>
                        </div>
                        {(event.nodeId || event.exceptionType) && (
                          <p className="mt-1 font-mono text-xs text-muted-foreground">
                            {[
                              event.nodeType,
                              event.nodeId && `node ${event.nodeId}`,
                              event.exceptionType,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                        )}
                        {event.traceback && event.traceback.length > 0 && (
                          <pre className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded bg-black/40 p-3 text-xs text-muted-foreground">
                            {event.traceback.join('')}
                          </pre>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
