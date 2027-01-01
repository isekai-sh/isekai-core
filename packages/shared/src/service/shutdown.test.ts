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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleShutdown, shutdownLimitMs } from './shutdown.js';

const LIMIT_MS = 1_000;
const never = () => new Promise<void>(() => {});
let signals: Record<string, () => void>;
let exit: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  signals = {};
  exit = vi.fn();
  vi.spyOn(process, 'on').mockImplementation(((name: string, handler: () => void) => {
    signals[name] = handler;
    return process;
  }) as never);
  vi.spyOn(process, 'exit').mockImplementation(exit as never);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const settle = () => vi.advanceTimersByTimeAsync(0);

describe('handleShutdown', () => {
  it('waits for the work, then exits with 0', async () => {
    let finish = () => {};
    const release = vi.fn();
    const shutdown = handleShutdown({
      name: 'Test',
      limitMs: LIMIT_MS,
      drain: () => new Promise((resolve) => (finish = resolve)),
      release,
    });
    expect(shutdown.isStopping()).toBe(false);

    signals.SIGTERM();
    await settle();
    expect(shutdown.isStopping()).toBe(true);
    expect(exit).not.toHaveBeenCalled();

    finish();
    await settle();
    expect(exit.mock.calls).toEqual([[0]]);
    await vi.advanceTimersByTimeAsync(LIMIT_MS * 2);
    expect(release).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it('gives up the work at the limit, before it exits', async () => {
    const release = vi.fn(async () => expect(exit).not.toHaveBeenCalled());
    handleShutdown({ name: 'Test', limitMs: LIMIT_MS, drain: never, release });

    signals.SIGTERM();
    await vi.advanceTimersByTimeAsync(LIMIT_MS - 1);
    expect(release).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(release).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('gives up the work at a second signal, and exits at once at a third', async () => {
    const release = vi.fn(never);
    handleShutdown({ name: 'Test', limitMs: LIMIT_MS, drain: never, release });

    signals.SIGTERM();
    signals.SIGINT();
    await settle();
    expect(release).toHaveBeenCalledTimes(1);
    expect(exit).not.toHaveBeenCalled();

    signals.SIGINT();
    expect(exit).toHaveBeenCalledWith(1);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('does not wait forever for the work to be given up', async () => {
    handleShutdown({ name: 'Test', limitMs: LIMIT_MS, drain: never, release: never });
    signals.SIGTERM();
    await vi.advanceTimersByTimeAsync(LIMIT_MS + 5_000);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('gives up the work when closing fails', async () => {
    const release = vi.fn(async () => {});
    const drain = () => Promise.reject(new Error('no'));
    handleShutdown({ name: 'Test', limitMs: LIMIT_MS, drain, release });
    signals.SIGTERM();
    await settle();
    expect(release).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);
  });
});

it('reads the limit from SHUTDOWN_LIMIT_SECONDS', () => {
  vi.stubEnv('SHUTDOWN_LIMIT_SECONDS', '');
  expect(shutdownLimitMs(60)).toBe(60_000);
  vi.stubEnv('SHUTDOWN_LIMIT_SECONDS', '5');
  expect(shutdownLimitMs(60)).toBe(5_000);
  vi.stubEnv('SHUTDOWN_LIMIT_SECONDS', 'soon');
  expect(() => shutdownLimitMs(60)).toThrow('SHUTDOWN_LIMIT_SECONDS');
});
