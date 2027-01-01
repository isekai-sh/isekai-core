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

/** Why a post failed, from the error that was saved: what to say about it and what helps. */
import type { PostProblem } from '@isekai/shared/api';
import { MAY_BE_LIVE_MESSAGE } from '@isekai/shared';

export type Failure = Omit<PostProblem, 'at'>;

export const MAY_BE_LIVE: Failure = {
  text: 'It may already be live',
  fix: 'answer',
  group: 'may_be_live',
};

/** What DeviantArt wrote, when it is a JSON answer. Older failures were saved like that. */
function readAnswer(text: string): string {
  try {
    const { error_description: description, error } = JSON.parse(text);
    return String(description || error || text);
  } catch {
    return text;
  }
}

/** Errors become the end of a sentence, so they lose their full stop and do not run on. */
function asEnding(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  const short = line.length > 200 ? `${line.slice(0, 199).replace(/\p{Cs}$/u, '')}…` : line;
  return short.replace(/\.$/, '');
}

/** DeviantArt refused the content. The field it names is the one to change. */
function describeRefusal(reason: string): Failure {
  const text = `DeviantArt refused it: ${asEnding(reason)}`;
  if (/\btags?\b|keyword/i.test(reason)) {
    const isTooMany = /too many|fewer|less|limit|max|more than/i.test(reason);
    return {
      text: isTooMany ? 'DeviantArt wants fewer tags' : text,
      fix: 'edit',
      field: 'tags',
      group: isTooMany ? 'tags' : `tags: ${asEnding(reason)}`,
    };
  }
  const field = (
    [
      ['title', /\btitle\b/i],
      ['description', /\b(description|artist comments?)\b/i],
      ['file', /\b(file|image|format|resolution|dimensions?|megapixels?|size)\b/i],
    ] as const
  ).find(([, pattern]) => pattern.test(reason))?.[0];
  return { text, fix: 'edit', ...(field && { field }), group: `refused: ${asEnding(reason)}` };
}

/** Errors that the publisher and the browser helper save, and what they mean for a person. */
export function describeFailure(errorMessage: string | null | undefined): Failure {
  const message = errorMessage?.trim();
  if (!message) return { text: 'No reason was saved', fix: 'retry', group: 'unknown' };
  if (message === MAY_BE_LIVE_MESSAGE) return MAY_BE_LIVE;

  const [, status = '', answer = ''] =
    message.match(/^DeviantArt publish error: (\d+)(?: - (.*))?$/s) ?? [];
  const refusal = message.match(/^DeviantArt validation error: (.+)$/s)?.[1];

  if (
    status === '401' ||
    /authentication failed|REFRESH_TOKEN_EXPIRED|account is reconnected/i.test(message)
  ) {
    return { text: 'DeviantArt did not accept the login', fix: 'reconnect', group: 'login' };
  }
  if (status === '403' || /permission denied/i.test(message)) {
    return {
      text: 'DeviantArt did not allow this for your login',
      fix: 'reconnect',
      group: 'permission',
    };
  }
  if (status === '429' || /rate limit|is limiting this account/i.test(message)) {
    return { text: 'DeviantArt received too many requests', fix: 'retry', group: 'busy' };
  }
  if (/^5/.test(status) || /^DeviantArt server error/.test(message)) {
    return { text: 'DeviantArt was down', fix: 'retry', group: 'outage' };
  }
  if (refusal || answer) return describeRefusal(readAnswer(refusal || answer));
  if (status) {
    return {
      text: `DeviantArt refused it without a reason (error ${status})`,
      fix: 'edit',
      group: `refused: ${status}`,
    };
  }
  if (/^DeviantArt did not confirm/.test(message)) {
    return { text: 'DeviantArt did not confirm it yet', fix: 'wait', group: 'checking' };
  }
  if (/fetch file from storage/i.test(message)) {
    return { text: 'The image could not be read from storage', fix: 'retry', group: 'storage' };
  }
  if (/fetch failed|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|aborted/i.test(message)) {
    return { text: 'The connection to DeviantArt failed', fix: 'retry', group: 'connection' };
  }
  if (/no files/i.test(message)) {
    return { text: 'It has no image', fix: 'edit', field: 'file', group: 'no_file' };
  }
  if (/^Publishing stopped after \d+ tries/.test(message)) {
    return { text: 'Isekai was interrupted several times', fix: 'retry', group: 'interrupted' };
  }
  if (/is live on DeviantArt, but saving that failed/.test(message)) {
    return {
      text: 'It is live, but saving that failed. Retry sends nothing again',
      fix: 'retry',
      group: 'not_saved',
    };
  }
  // Ids and numbers differ between posts that failed for the same cause
  const group = asEnding(message).replace(/"[^"]*"|\d+/g, '#');
  return { text: asEnding(message), fix: 'retry', group };
}
