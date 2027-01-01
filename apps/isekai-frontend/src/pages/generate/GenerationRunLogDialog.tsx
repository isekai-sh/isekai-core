/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  generation,
  type GenerationRun,
  type GenerationRunEvent,
  type GenerationRunReport,
} from '@/lib/api/generation';
import { logClock } from './run-words';
import { formatServerDateTime } from '@/lib/timezone';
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
  return formatServerDateTime(value);
}

function stateLabel(report: GenerationRunReport): string {
  if (report.state === 'not_submitted') return 'Waiting in Isekai';
  if (report.state === 'not_found') return 'Not found';
  return report.state.charAt(0).toUpperCase() + report.state.slice(1);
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
  const terminalRef = useRef<HTMLPreElement>(null);

  const load = useCallback(
    async (showSpinner = false) => {
      if (!run) return;
      if (showSpinner) setLoading(true);
      try {
        const response = await generation.getRunReport(run.id);
        setReport(response.report);
        setError(null);
      } catch (loadError) {
        setError(messageFrom(loadError));
      } finally {
        if (showSpinner) setLoading(false);
      }
    },
    [run]
  );

  useEffect(() => {
    if (!open || !run) return;
    let stopped = false;
    let timer: number | undefined;
    setReport(null);
    setError(null);
    const poll = async (first = false) => {
      await load(first);
      if (!stopped) timer = window.setTimeout(() => void poll(), 1_000);
    };
    void poll(true);
    return () => {
      stopped = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [open, run, load]);

  const terminalText = useMemo(
    () =>
      report?.logs.entries
        .map((entry) => {
          const time = logClock(entry.timestamp);
          return `[${time}] ${entry.message.replace(/\n+$/g, '')}`;
        })
        .join('\n') ?? '',
    [report?.logs.entries]
  );

  useEffect(() => {
    if (terminalRef.current) terminalRef.current.scrollTop = terminalRef.current.scrollHeight;
  }, [terminalText]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Terminal className="h-5 w-5 text-primary" />
            {run?.recipe?.name ?? 'Generation'} run details
          </DialogTitle>
          <DialogDescription>
            Execution events and the complete server log reported by ComfyUI.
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
                Position in line: {report.queuePosition}
              </span>
            )}
            {report && (
              <span className="text-sm text-muted-foreground">{report.connectionName}</span>
            )}
          </div>
          <Button variant="outline" size="sm" onClick={() => void load(true)} disabled={loading}>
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

        <ScrollArea className="h-[60vh] min-w-0 pr-4">
          {error && (
            <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">
              {error}
            </div>
          )}
          {!report ? (
            <div className="flex h-40 items-center justify-center text-muted-foreground">
              <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Reading ComfyUI…
            </div>
          ) : (
            <div className="space-y-5">
              <section className="overflow-hidden rounded-lg border bg-black/60">
                <div className="flex items-center justify-between border-b border-white/10 px-3 py-2">
                  <div className="flex items-center gap-2 text-xs font-medium text-white/80">
                    <span className="relative flex h-2 w-2">
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                      <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
                    </span>
                    Complete ComfyUI server log
                  </div>
                  <span className="text-xs text-white/40">refreshes every second</span>
                </div>
                {report.logs.available ? (
                  <pre
                    ref={terminalRef}
                    className="h-72 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-xs leading-5 text-emerald-100/80"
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

              <section className="space-y-3">
                <h3 className="text-sm font-medium">Execution events</h3>
                {report.events.length === 0 ? (
                  <div className="rounded-lg border p-4 text-sm text-muted-foreground">
                    ComfyUI no longer has execution history for this prompt.
                  </div>
                ) : (
                  report.events.map((event, index) => {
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
                  })
                )}
              </section>
            </div>
          )}
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
