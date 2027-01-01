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

import { useState } from 'react';
import { X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { SavedMenu } from './SavedMenu';

interface TagFieldProps {
  value: string[];
  onChange(value: string[]): void;
  /** Offers the saved tags */
  suggestSaved?: boolean;
}

/** Tags as chips. Enter or a comma adds what was typed, Backspace in the empty field removes one. */
export function TagField({ value, onChange, suggestSaved = false }: TagFieldProps) {
  const [text, setText] = useState('');
  const add = (tags: string[]) => {
    const next = [...new Set([...value, ...tags.map((tag) => tag.trim()).filter(Boolean)])];
    if (next.length !== value.length) onChange(next);
  };
  const addTyped = (typed = text) => {
    add(typed.split(','));
    setText('');
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      {value.map((tag) => (
        <span
          key={tag}
          className="flex max-w-full items-center gap-1 rounded-md bg-secondary py-1 pl-2 pr-1 text-sm"
        >
          <span className="break-all">{tag}</span>
          <button
            type="button"
            aria-label={`Remove ${tag}`}
            onClick={() => onChange(value.filter((other) => other !== tag))}
            className="rounded p-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </span>
      ))}
      <Input
        aria-label="Add a tag"
        placeholder="Add a tag"
        value={text}
        onChange={(event) => {
          const typed = event.target.value;
          if (typed.includes(',')) addTyped(typed);
          else setText(typed);
        }}
        onBlur={() => addTyped()}
        onKeyDown={(event) => {
          if (event.key === 'Backspace' && !text && value.length > 0) {
            onChange(value.slice(0, -1));
          }
          if (event.key !== 'Enter') return;
          event.preventDefault();
          addTyped();
        }}
        className="w-40"
      />
      {suggestSaved && (
        <SavedMenu
          kind="tag"
          onPick={({ content }) => {
            if ('tags' in content) add(content.tags);
          }}
        />
      )}
    </div>
  );
}
