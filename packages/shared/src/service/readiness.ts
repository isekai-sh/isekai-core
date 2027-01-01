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

import { buildInfo } from './build-info.js';

const TIMEOUT_MS = 2_000;

/** Fails or returns false if the thing it checks is not usable. */
export type Check = () => unknown;

export interface Readiness {
  isReady: boolean;
  checks: Record<string, boolean>;
}

/**
 * Whether a service can do its work right now. Each check has two seconds. One that is still
 * waiting is not started again, so checks against a dead server do not pile up.
 *
 * The reasons go to the log, once per outage. Callers only learn which check failed.
 */
export function createReadiness(name: string, checks: Record<string, Check>) {
  const running = new Map<string, Promise<unknown>>();
  const failing = new Set<string>();

  async function passes(key: string, check: Check): Promise<boolean> {
    let pending = running.get(key);
    if (!pending) {
      pending = Promise.resolve()
        .then(check)
        .finally(() => running.delete(key));
      running.set(key, pending);
    }

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('No answer in time')), TIMEOUT_MS);
    });
    try {
      if ((await Promise.race([pending, timeout])) === false) throw new Error('Not running');
      if (failing.delete(key)) console.log(`[${name}] Ready check passes again: ${key}`);
      return true;
    } catch (error) {
      if (!failing.has(key)) {
        failing.add(key);
        // Prisma puts the cause on the last line
        const reason = String((error as Error)?.message ?? error)
          .trim()
          .split('\n')
          .at(-1);
        console.error(`[${name}] Ready check fails: ${key}: ${reason}`);
      }
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  return async (): Promise<Readiness> => {
    const results = await Promise.all(
      Object.entries(checks).map(async ([key, check]) => [key, await passes(key, check)] as const)
    );
    return { isReady: results.every(([, isOk]) => isOk), checks: Object.fromEntries(results) };
  };
}

interface JsonResponse {
  status(code: number): { json(body: unknown): unknown };
}

/** `/health`: the process runs and answers, and which build it is. It looks at nothing else. */
export function healthHandler(service: string) {
  return (_request: unknown, response: JsonResponse) => {
    response.status(200).json({
      status: 'healthy',
      service,
      ...buildInfo(),
      uptime: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  };
}

/** `/ready`: 200 if the service can do its work, otherwise 503. */
export function readyHandler(service: string, checks: Record<string, Check>) {
  const check = createReadiness(service, checks);
  return async (_request: unknown, response: JsonResponse) => {
    const { isReady, checks: results } = await check();
    response.status(isReady ? 200 : 503).json({
      status: isReady ? 'ready' : 'not_ready',
      service,
      checks: results,
      timestamp: new Date().toISOString(),
    });
  };
}
