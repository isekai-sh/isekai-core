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

import { ACCOUNT_HEADER, type ApiErrorBody, type ApiErrorCode } from '@isekai/shared/api';

/** Runtime configuration from /config.js, so the same image works in every environment. */
export const API_URL: string = (window as any).ISEKAI_CONFIG?.API_URL || '/api';

/** A failed request. The message can always be shown to the artist. */
export class ApiError extends Error {
  constructor(
    /** 0 when there was no answer at all, 408 when it took too long. */
    public status: number,
    message: string,
    /** The whole answer, if it was JSON. It can hold more, such as the current version. */
    public body?: Partial<ApiErrorBody> & Record<string, unknown>,
    /** How long the server asked to wait before the next try. */
    public retryAfterMs?: number
  ) {
    super(message);
    this.name = 'ApiError';
  }

  get code(): ApiErrorCode | undefined {
    return this.body?.code;
  }

  /** What is wrong in which field, after a 400. */
  get fields(): Record<string, string> {
    return this.body?.fields ?? {};
  }
}

let accountId: string | undefined;

/** The account of this tab. Every request names it, so that none can act on another one. */
export function setRequestAccount(id: string | undefined): void {
  accountId = id;
}

/** What to tell the artist about any error. */
export function errorText(error: unknown, fallback = 'Something went wrong. Try again.'): string {
  return (error instanceof Error && error.message) || fallback;
}

export interface RequestOptions extends Omit<RequestInit, 'signal'> {
  /** For requests that the server needs longer for. */
  timeoutMs?: number;
}

const READ_TIMEOUT_MS = 30_000;
const WRITE_TIMEOUT_MS = 60_000;

/** Waits before the second and the third try of a read. */
const RETRY_DELAYS_MS = [500, 1_500];
/** If the server asks for more than this, the artist sees the error and decides. */
const MAX_RETRY_WAIT_MS = 5_000;

const isRead = ({ method = 'GET' }: RequestOptions) => method.toUpperCase() === 'GET';

let refused = () => {};

/**
 * Called when the server answers that nobody is signed in, or not this account, or that DeviantArt
 * has to be connected again. A 401 can also be DeviantArt refusing, so check first.
 */
export function onUnauthorized(handler: () => void): void {
  refused = handler;
}

const STATUS_TEXT: Record<number, string> = {
  401: 'Your session has ended. Log in again.',
  403: 'You are not allowed to do this.',
  404: 'This was not found. It may have been deleted.',
  413: 'This is too large to send.',
  429: 'Too many requests. Wait a few minutes and try again.',
  502: 'Isekai is not available right now. Try again in a minute.',
  503: 'Isekai is not available right now. Try again in a minute.',
  504: 'Isekai is not available right now. Try again in a minute.',
};

function readable(reason: unknown): string | undefined {
  if (typeof reason !== 'string' || /^internal server error$/i.test(reason.trim())) return;
  return reason.trim() || undefined;
}

function parseJson(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function retryAfterMs(response: Response): number | undefined {
  const value = response.headers.get('Retry-After');
  if (!value) return undefined;
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isNaN(ms) ? undefined : Math.max(0, ms);
}

/** Answers are `{ error, message }`, only `{ error }`, or text. A proxy may answer with a page. */
function failure(response: Response, text: string): ApiError {
  const { status } = response;
  const isText = response.headers.get('Content-Type')?.startsWith('text/plain');
  const body = parseJson(text);
  const message =
    readable(body?.message) ??
    readable(body?.error) ??
    (isText && text.length <= 300 ? readable(text) : undefined) ??
    STATUS_TEXT[status] ??
    (status >= 500
      ? 'Something went wrong on the server. Try again.'
      : `The request was refused (error ${status}).`);
  return new ApiError(status, message, body, retryAfterMs(response));
}

async function send<T>(endpoint: string, options: RequestOptions): Promise<T> {
  const { timeoutMs = isRead(options) ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS, ...init } = options;
  const controller = new AbortController();
  // Also covers an answer that starts and then stops
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  let text: string;
  try {
    response = await fetch(`${API_URL}${endpoint}`, {
      ...init,
      signal: controller.signal,
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(accountId ? { [ACCOUNT_HEADER]: accountId } : {}),
        ...init.headers,
      },
    });
    text = await response.text();
  } catch {
    const timedOut = controller.signal.aborted;
    const reason = timedOut ? 'Isekai took too long to answer.' : 'Isekai did not answer.';
    const advice = isRead(options)
      ? 'Check your connection and try again.'
      : 'This may still have worked, so refresh the page before you try again.';
    throw new ApiError(timedOut ? 408 : 0, `${reason} ${advice}`);
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) throw failure(response, text);
  if (!text) return undefined as T;

  const body = parseJson(text);
  if (body === undefined) {
    throw new ApiError(502, 'Isekai sent an unexpected answer. Reload the page and try again.');
  }
  return body;
}

/** How long to wait before the next try, or undefined to give up. */
function retryDelay(error: unknown, retries: number): number | undefined {
  const delay = RETRY_DELAYS_MS[retries];
  if (delay === undefined || !(error instanceof ApiError)) return undefined;
  if (error.retryAfterMs !== undefined) {
    return error.retryAfterMs <= MAX_RETRY_WAIT_MS
      ? Math.max(delay, error.retryAfterMs)
      : undefined;
  }
  return error.status === 0 || error.status >= 500 ? delay : undefined;
}

/**
 * The one way to call the API. It has a timeout, and it is the only place that retries: reads up
 * to twice, writes never. So queries and mutations must not retry by themselves.
 */
export async function request<T>(endpoint: string, options: RequestOptions = {}): Promise<T> {
  for (let retries = 0; ; retries++) {
    try {
      return await send<T>(endpoint, options);
    } catch (error) {
      const isRefused =
        error instanceof ApiError &&
        (error.status === 401 ||
          error.code === 'account_not_signed_in' ||
          error.code === 'reconnect_needed');
      if (isRefused) refused();
      const delay = isRead(options) ? retryDelay(error, retries) : undefined;
      if (delay === undefined) throw error;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}
