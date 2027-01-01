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
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 */

import type { PrismaClient } from '@prisma/client';

type Db = Pick<PrismaClient, 'comfyConnection'>;

const ANSWER_TIMEOUT_MS = 5_000;
/** Runs read the server every few seconds. Saving every answer would only add writes. */
const SAVE_ANSWER_EVERY_MS = 30_000;

/** The server gave no usable answer, which says nothing about the workflow. */
export class ComfyUnreachableError extends Error {
  override name = 'ComfyUnreachableError';
}

function unreachableReason(error: unknown, timeoutMs: number): string {
  if (!(error instanceof Error)) return 'No answer';
  if (error.name === 'TimeoutError' || error.name === 'AbortError') {
    return `No answer within ${timeoutMs / 1000} seconds`;
  }
  // Node only says "fetch failed"; the code is on the cause
  const code = (error.cause as { code?: unknown } | undefined)?.code;
  if (code === 'ECONNREFUSED') return 'Connection refused (ECONNREFUSED)';
  if (code === 'EHOSTUNREACH') return 'No route to the server (EHOSTUNREACH)';
  if (code === 'ENOTFOUND') return 'Server name not found (ENOTFOUND)';
  if (typeof code === 'string') return `Connection failed (${code})`;
  return error.message.slice(0, 200);
}

/** @throws ComfyUnreachableError for anything but a JSON answer with a success status */
export async function readComfyJson(
  baseUrl: string,
  path: string,
  timeoutMs = ANSWER_TIMEOUT_MS
): Promise<unknown> {
  try {
    // A redirect could lead this server to any address, such as another service beside it
    const response = await fetch(`${baseUrl}${path}`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status >= 300 && response.status < 400) {
      throw new ComfyUnreachableError('This address leads to another one. Enter that one instead');
    }
    if (!response.ok) throw new ComfyUnreachableError(`ComfyUI returned HTTP ${response.status}`);
    return await response.json();
  } catch (error) {
    if (error instanceof ComfyUnreachableError) throw error;
    if (error instanceof SyntaxError) {
      throw new ComfyUnreachableError('The answer was not from ComfyUI');
    }
    throw new ComfyUnreachableError(unreachableReason(error, timeoutMs));
  }
}

/** Saved on every connection with this URL: accounts can share one server. */
export async function recordComfyAnswer(db: Db, baseUrl: string, now = new Date()): Promise<void> {
  const recovered = await db.comfyConnection.updateMany({
    where: { baseUrl, unreachableSince: { not: null } },
    data: { lastOkAt: now, unreachableSince: null, lastError: null },
  });
  if (recovered.count > 0) {
    console.log(`[Generation] ComfyUI at ${baseUrl} answers again`);
    return;
  }
  await db.comfyConnection.updateMany({
    where: {
      baseUrl,
      OR: [
        { lastOkAt: null },
        { lastOkAt: { lt: new Date(now.getTime() - SAVE_ANSWER_EVERY_MS) } },
      ],
    },
    data: { lastOkAt: now },
  });
}

/** Keeps the time of the first missing answer, and logs only that one. */
export async function recordComfyFailure(
  db: Db,
  baseUrl: string,
  reason: string,
  now = new Date()
): Promise<void> {
  const lost = await db.comfyConnection.updateMany({
    where: { baseUrl, unreachableSince: null },
    data: { unreachableSince: now, lastError: reason },
  });
  if (lost.count > 0) {
    console.warn(`[Generation] ComfyUI at ${baseUrl} does not answer: ${reason}`);
    return;
  }
  await db.comfyConnection.updateMany({
    where: { baseUrl, NOT: { lastError: reason } },
    data: { lastError: reason },
  });
}

/**
 * Ask the server for its queue and save whether it answered.
 *
 * @returns why it did not answer, or null if it did
 */
export async function checkComfyServer(
  db: Db,
  baseUrl: string,
  now = new Date()
): Promise<string | null> {
  try {
    await readComfyJson(baseUrl, '/queue');
  } catch (error) {
    if (!(error instanceof ComfyUnreachableError)) throw error;
    await recordComfyFailure(db, baseUrl, error.message, now);
    return error.message;
  }
  await recordComfyAnswer(db, baseUrl, now);
  return null;
}
