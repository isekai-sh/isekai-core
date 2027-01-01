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

import { useId, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';

/** Whether the text really reached the clipboard. Over plain HTTP the first way does not exist. */
async function copyText(text: string, field: HTMLTextAreaElement): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    field.focus();
    field.select();
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    }
  }
}

/** Something to paste elsewhere. Says "Copied" only when it was; else the text stays selected. */
export function CopyField({
  label,
  value,
  copyLabel = 'Copy',
  rows = 1,
}: {
  label: string;
  value: string;
  copyLabel?: string;
  rows?: number;
}) {
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const [result, setResult] = useState<{ value: string; copied: boolean }>();
  const state = result?.value === value ? result : undefined;

  const copy = async () => {
    const copied = await copyText(value, field.current!);
    setResult({ value, copied });
    if (!copied) {
      field.current!.focus();
      field.current!.select();
    }
  };

  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
        <textarea
          id={id}
          ref={field}
          readOnly
          rows={rows}
          value={value}
          onFocus={(event) => event.target.select()}
          className="min-w-0 flex-1 resize-none rounded-md [overflow-wrap:anywhere] border border-input bg-background px-3 py-2 font-mono text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <Button type="button" variant="outline" className="min-h-10" onClick={() => void copy()}>
          {state?.copied ? <Check /> : <Copy />}
          {state?.copied ? 'Copied' : copyLabel}
        </Button>
      </div>
      {state && !state.copied && (
        <p role="alert" className="text-sm text-destructive">
          Copying did not work. The text is selected: press Ctrl+C, or Cmd+C on a Mac.
        </p>
      )}
    </div>
  );
}
