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

import { useRef, useState } from 'react';

export interface Selection {
  /** The chosen ids, also of posts that are not loaded */
  ids: string[];
  count: number;
  has(id: string): boolean;
  /** With shiftKey: everything from the last one to this one */
  toggle(id: string, event?: { shiftKey: boolean }): void;
  /** The loaded ones, or these ids */
  selectAll(ids?: string[]): void;
  /** Leaves only these, for example the refused ones */
  keep(ids: string[]): void;
  clear(): void;
}

/**
 * Chosen posts of a list.
 *
 * @param listed the ids of the loaded rows, in order. One that leaves them is no longer chosen.
 * @param filter a new value, such as another search, starts over
 */
export function useSelection(listed: string[], filter: unknown = ''): Selection {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [known, setKnown] = useState({ listed, filter: JSON.stringify(filter) });
  const anchor = useRef<string | null>(null);

  // While rendering, so that no action can still see a post that has left
  const filterKey = JSON.stringify(filter);
  if (known.filter !== filterKey || known.listed.join() !== listed.join()) {
    const now = new Set(listed);
    const gone = new Set(known.listed.filter((id) => !now.has(id)));
    setKnown({ listed, filter: filterKey });
    setChosen(
      known.filter === filterKey ? new Set([...chosen].filter((id) => !gone.has(id))) : new Set()
    );
  }

  return {
    ids: [...chosen],
    count: chosen.size,
    has: (id) => chosen.has(id),
    toggle: (id, event) => {
      const from = anchor.current === null ? -1 : listed.indexOf(anchor.current);
      const to = listed.indexOf(id);
      anchor.current = id;
      const isOn = !chosen.has(id);
      const range =
        event?.shiftKey && from >= 0 && to >= 0
          ? listed.slice(Math.min(from, to), Math.max(from, to) + 1)
          : [id];
      setChosen((before) => {
        const next = new Set(before);
        for (const one of range) {
          if (isOn) next.add(one);
          else next.delete(one);
        }
        return next;
      });
    },
    selectAll: (ids = listed) => setChosen(new Set(ids)),
    keep: (ids) => setChosen(new Set(ids)),
    clear: () => setChosen(new Set()),
  };
}
