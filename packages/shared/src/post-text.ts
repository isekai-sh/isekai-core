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

/** The state of a post in one sentence. No imports besides times, so the frontend uses it too. */
import type { PostRow } from './api/index.js';
import { formatDate, formatTime, toZoned } from './schedule.js';

const MINUTE = 60_000;

const clock = (date: Date, timeZone: string) => formatTime(date, timeZone).slice(0, 5);

/** "Today", "Tomorrow", "Yesterday", or "Tue 5 Jan". `isInText`: "today" */
export function dayText(date: Date, timeZone: string, now = new Date(), isInText = false): string {
  const names = { [-1]: 'Yesterday', 0: 'Today', 1: 'Tomorrow' } as Record<number, string>;
  const day = (value: Date) => {
    const { year, month, day } = toZoned(value, timeZone);
    return Date.UTC(year, month - 1, day);
  };
  const days = Math.round((day(date) - day(now)) / (24 * 60 * MINUTE));
  const name = names[days];
  if (!name) return formatDate(date, timeZone, now);
  return isInText ? name.toLowerCase() : name;
}

/** "Today 19:30", "Tue 5 Jan 19:30". `isInText`: "today 19:30" */
export function dayAndTime(
  date: Date,
  timeZone: string,
  now = new Date(),
  isInText = false
): string {
  return `${dayText(date, timeZone, now, isInText)} ${clock(date, timeZone)}`;
}

/** "Daily gallery", "Daily gallery or Evening set", "Daily gallery, Evening set or 3 others" */
function oneOf(names: readonly string[]): string {
  if (names.length <= 2) return names.join(' or ');
  const rest = names.length - 2;
  return `${names[0]}, ${names[1]} or ${rest === 1 ? 'another one' : `${rest} others`}`;
}

export interface PostSentenceOptions {
  timeZone: string;
  now?: Date;
  /** Names of the automations that are on and can take a Ready post. Left out: not known. */
  takenBy?: readonly string[];
}

/** "Goes out Tue 5 Jan 19:30, planned by Daily gallery" */
export function postSentence(
  post: PostRow,
  { timeZone, now = new Date(), takenBy }: PostSentenceOptions
): string {
  const day = (date: Date) => dayText(date, timeZone, now, true);
  const at = (time: string | null) =>
    time ? dayAndTime(new Date(time), timeZone, now, true) : 'soon';
  const readers = post.audience ? `subscribers of ${post.audience.tiers.join(', ')}` : null;

  switch (post.state) {
    case 'review':
      return `In Review since ${day(new Date(post.addedAt))}`;
    case 'ready':
      if (post.privateCopy) {
        return 'Ready. Already private on DeviantArt; only you or a subscriber automation can publish it.';
      }
      if (!takenBy) return 'Ready';
      return takenBy.length > 0
        ? `Ready. ${oneOf(takenBy)} can take it at any time.`
        : 'Ready. It goes out only when you schedule it.';
    case 'scheduled': {
      if (post.expectedAt) return `Waits until posting resumes, then about ${at(post.expectedAt)}`;
      const from = post.goesOutAt ? new Date(post.goesOutAt) : null;
      const until = post.goesOutBy ? new Date(post.goesOutBy) : from;
      if (until && until.getTime() + MINUTE < now.getTime()) {
        const reason = post.problem ? `: ${post.problem.text}` : '';
        return `Late since ${at(post.goesOutBy ?? post.goesOutAt)}, trying again${reason}`;
      }
      if (from && from <= now) return 'Going out now';
      const isRange = from && until && until > from;
      const time = isRange
        ? `${day(from)} between ${clock(from, timeZone)} and ${clock(until, timeZone)}`
        : at(post.goesOutAt);
      const planner =
        post.by?.type === 'automation'
          ? `, planned by ${post.by.name}`
          : post.by?.type === 'agent'
            ? `, planned by agent ${post.by.name}`
            : '';
      return `Goes out ${time}${planner}`;
    }
    case 'sending':
      return 'Going out now';
    case 'waiting_helper':
      return `For ${readers ?? 'subscribers'}. Waiting for your browser helper`;
    case 'published':
      return readers
        ? `Sent to ${readers} ${at(post.publishedAt)}`
        : `Went out ${at(post.publishedAt)}`;
    case 'failed':
      return post.problem
        ? `Failed ${at(post.problem.at)}: ${post.problem.text}`
        : 'Failed for an unknown reason';
    case 'trash':
      return post.trashUntil
        ? `In Trash, deleted for good on ${formatDate(new Date(post.trashUntil), timeZone, now)}`
        : 'In Trash';
  }
}
