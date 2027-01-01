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

import type { RunRow } from '@isekai/shared/api';

export const count = (number: number, one: string) => `${number} ${one}${number === 1 ? '' : 's'}`;

/** What came of a run: "2 of 5 went out, 1 failed, 2 still to come" */
export function runText(run: RunRow): string {
  const { outcome, wanted, taken, wentOut, failed, onTheWay, missed, sample } = run;
  if (outcome === 'working') {
    return taken > 0 ? `${taken} of ${wanted} taken so far` : 'Starts within a minute';
  }
  if (outcome === 'missed') return `${count(Math.max(1, missed), 'run')} missed`;
  if (outcome === 'skipped') return 'Skipped';
  if (!run.detailed) return taken > 0 ? `${count(taken, 'image')} taken` : 'Nothing was posted';

  if (onTheWay > 0 && onTheWay === taken) return `${onTheWay} of ${wanted} on the way`;
  const changed = taken - wentOut - failed - onTheWay;

  // Posts for subscribers have a private copy too, but only until the browser helper sends them
  const isPrivate =
    sample.length > 0 && sample.every(({ privateCopy, audience }) => privateCopy && !audience);
  return [
    `${wentOut} of ${wanted} ${isPrivate ? 'uploaded as private' : 'went out'}`,
    failed > 0 && `${failed} failed`,
    onTheWay > 0 && `${onTheWay} still to come`,
    changed > 0 && `${changed} changed by you since`,
  ]
    .filter(Boolean)
    .join(', ');
}

/** Why it did not do all it should. */
export function runReason(run: RunRow): string | null {
  if (run.reason) return run.reason.text;
  return run.detailed ? null : 'No details were kept before this version.';
}

export const isProblem = ({ outcome }: RunRow) => !['done', 'working'].includes(outcome);
