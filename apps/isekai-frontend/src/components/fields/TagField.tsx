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
import { TagTemplateSelector } from '@/components/TemplateSelector';
import { Input } from '@/components/ui/input';

interface TagFieldProps {
  value: string[];
  onChange(value: string[]): void;
  /** Offers the saved tags */
  suggestSaved?: boolean;
}

export function TagField({ value, onChange, suggestSaved = false }: TagFieldProps) {
  const [text, setText] = useState('');
  const add = (tags: string[]) =>
    onChange([...new Set([...value, ...tags.map((tag) => tag.trim()).filter(Boolean)])]);
  const addTyped = () => {
    add(text.split(','));
    setText('');
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      {value.map((tag) => (
        <span key={tag} className="flex items-center gap-1 rounded bg-secondary px-2 py-1 text-sm">
          {tag}
          <button
            type="button"
            aria-label={`Remove ${tag}`}
            onClick={() => onChange(value.filter((other) => other !== tag))}
          >
            <X className="h-3 w-3" />
          </button>
        </span>
      ))}
      <Input
        aria-label="Add a tag"
        placeholder="Add a tag"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={addTyped}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          addTyped();
        }}
        className="w-40"
      />
      {suggestSaved && <TagTemplateSelector currentTags={value} onSelect={add} />}
    </div>
  );
}
