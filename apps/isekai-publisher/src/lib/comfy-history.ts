/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

type ComfyHistoryOutcome = { status: 'completed' } | { status: 'failed'; errorMessage: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readComfyHistoryOutcome(
  value: unknown,
  promptId: string
): ComfyHistoryOutcome | null {
  if (!isRecord(value) || !isRecord(value[promptId])) return null;
  const entry = value[promptId];
  if (!isRecord(entry.status)) return null;

  if (entry.status.status_str === 'success' && entry.status.completed === true) {
    return { status: 'completed' };
  }

  if (entry.status.status_str !== 'error') return null;

  const messages = Array.isArray(entry.status.messages) ? entry.status.messages : [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (
      Array.isArray(message) &&
      message[0] === 'execution_error' &&
      isRecord(message[1]) &&
      typeof message[1].exception_message === 'string'
    ) {
      return { status: 'failed', errorMessage: message[1].exception_message.slice(0, 1000) };
    }
  }

  return { status: 'failed', errorMessage: 'ComfyUI workflow execution failed' };
}
