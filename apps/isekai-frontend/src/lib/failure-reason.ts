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

/** What DeviantArt wrote, when it is a JSON answer. Older failures were saved like that. */
function readAnswer(text: string): string {
  try {
    const { error_description: description, error } = JSON.parse(text);
    return String(description || error || text);
  } catch {
    return text;
  }
}

const asSentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** Why a post failed, in words that say what to do next. */
export function describeFailure(errorMessage: string | null | undefined): string {
  const message = errorMessage?.trim();
  if (!message) return 'No reason was saved. Retry to see if it works now.';

  const [, status = '', answer = ''] =
    message.match(/^DeviantArt publish error: (\d+)(?: - (.*))?$/s) ?? [];
  const reason = answer || (message.match(/^DeviantArt validation error: (.+)$/s)?.[1] ?? '');

  if (reason)
    return `DeviantArt refused it: ${asSentence(readAnswer(reason))} Edit it, then retry.`;
  if (status === '401' || /authentication failed|REFRESH_TOKEN_EXPIRED/.test(message)) {
    return 'DeviantArt did not accept the login. Reconnect your account, then retry.';
  }
  if (status === '403' || /permission denied/.test(message)) {
    return 'DeviantArt did not allow this. Check the permissions of your account, then retry.';
  }
  if (status === '429' || /rate limit/i.test(message)) {
    return 'DeviantArt received too many requests. Retry in a while.';
  }
  if (/^5/.test(status) || /^DeviantArt server error/.test(message)) {
    return 'DeviantArt had a problem on its side, also after several tries. Retry in a while.';
  }
  if (status) return `DeviantArt refused it (error ${status}). Check the post, then retry.`;
  if (/fetch failed|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|aborted/i.test(message)) {
    return 'The connection failed, also after several tries. Retry in a while.';
  }
  return message;
}
