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

/** How long `release` may take once the process has to stop. */
const RELEASE_LIMIT_MS = 5_000;

/**
 * The limit for finishing work on a stop, in ms. `stop_grace_period` in the compose files has
 * to be longer, by more than the 5 seconds that a forced stop may take.
 */
export function shutdownLimitMs(defaultSeconds: number): number {
  const raw = process.env.SHUTDOWN_LIMIT_SECONDS;
  if (!raw) return defaultSeconds * 1000;
  const seconds = Number(raw);
  if (!(seconds > 0)) {
    throw new Error(`SHUTDOWN_LIMIT_SECONDS must be a number above 0, got: ${raw}`);
  }
  return seconds * 1000;
}

export interface ShutdownOptions {
  name: string;
  limitMs: number;
  /** Stop taking work, wait for the work that runs, then close all connections. */
  drain: () => Promise<void>;
  /** Give up the work that did not finish, so that it can continue elsewhere. */
  release?: () => Promise<void>;
}

/**
 * The one way a service stops. SIGTERM or SIGINT starts `drain`, and the process exits when it
 * is done. At the limit, at a second signal or if `drain` fails, it runs `release` and exits
 * with code 1. One more signal exits at once.
 */
export function handleShutdown({ name, limitMs, drain, release }: ShutdownOptions) {
  let state: 'running' | 'draining' | 'forced' = 'running';

  async function force(reason: string): Promise<void> {
    if (state === 'forced') return process.exit(1);
    state = 'forced';
    console.error(`[${name}] Stopping without finishing: ${reason}`);
    setTimeout(() => process.exit(1), RELEASE_LIMIT_MS);
    try {
      await release?.();
    } catch (error) {
      console.error(`[${name}] Could not give up the unfinished work:`, error);
    }
    process.exit(1);
  }

  async function stop(signal: string): Promise<void> {
    if (state !== 'running') return force(`${signal} received again`);
    state = 'draining';
    console.log(`[${name}] ${signal} received, finishing the running work`);
    const limit = setTimeout(
      () => void force(`the limit of ${limitMs / 1000} seconds is over`),
      limitMs
    );
    try {
      await drain();
    } catch (error) {
      console.error(`[${name}] Stopping failed:`, error);
      clearTimeout(limit);
      if (state === 'draining') await force('an error');
      return;
    }
    if (state !== 'draining') return;
    clearTimeout(limit);
    console.log(`[${name}] Stopped`);
    process.exit(0);
  }

  process.on('SIGTERM', () => void stop('SIGTERM'));
  process.on('SIGINT', () => void stop('SIGINT'));

  return {
    isStopping: () => state !== 'running',
    /** Stop after an error that leaves the process in an unknown state. */
    fail: (reason: string) => void force(reason),
  };
}
