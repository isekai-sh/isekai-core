/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { generation, type ComfyConnectionReport } from '@/lib/api/generation';
import { logClock } from './run-words';
import { cn } from '@/lib/utils';

function messageFrom(error: unknown): string {
  return error instanceof Error ? error.message : 'Could not read ComfyUI logs';
}

export function ComfyServerLog({
  connectionId,
  connectionName,
  ownerUsername,
  heightClassName = 'h-64',
}: {
  connectionId: string;
  connectionName: string;
  ownerUsername?: string | null;
  heightClassName?: string;
}) {
  const [report, setReport] = useState<ComfyConnectionReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const terminalRef = useRef<HTMLPreElement>(null);

  const load = useCallback(async () => {
    try {
      const response = await generation.getConnectionReport(connectionId);
      setReport(response.report);
      setError(null);
    } catch (loadError) {
      setError(messageFrom(loadError));
    }
  }, [connectionId]);

  useEffect(() => {
    setReport(null);
    setError(null);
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
    <section className="min-w-0 overflow-hidden rounded-lg border bg-black/60">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2 text-xs font-medium text-white/80">
          <span className="relative flex h-2 w-2 shrink-0">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
          </span>
          <span className="truncate">{connectionName} live log</span>
        </div>
        <div className="flex items-center gap-3 text-[11px] text-white/45">
          {report?.queue.available && (
            <span>
              {report.queue.running} running · {report.queue.pending} pending
            </span>
          )}
          {ownerUsername && <span>Owner @{ownerUsername}</span>}
          <span>1s live</span>
        </div>
      </div>
      {error ? (
        <div className={cn('overflow-auto p-4 text-sm text-white/60', heightClassName)}>
          Log stream unavailable: {error}
        </div>
      ) : !report ? (
        <div
          className={cn('flex items-center justify-center text-sm text-white/60', heightClassName)}
        >
          <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Connecting to log stream…
        </div>
      ) : report.logs.available ? (
        <pre
          ref={terminalRef}
          className={cn(
            'overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-xs leading-5 text-emerald-100/80',
            heightClassName
          )}
        >
          {terminalText || 'Waiting for ComfyUI log output…'}
        </pre>
      ) : (
        <div className={cn('overflow-auto p-4 text-sm text-white/60', heightClassName)}>
          ComfyUI log stream unavailable
          {report.logs.errorMessage ? `: ${report.logs.errorMessage}` : '.'}
        </div>
      )}
    </section>
  );
}
