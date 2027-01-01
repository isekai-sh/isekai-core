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

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(path.resolve(__dirname, 'index.css'), 'utf-8');
const tokens = new Map(
  [...css.matchAll(/--([\w-]+): (\d+) (\d+)% (\d+)%;/g)].map(([, name, h, s, l]) => [
    name,
    [Number(h), Number(s) / 100, Number(l) / 100] as const,
  ])
);

/** Relative luminance of WCAG */
function luminance(name: string): number {
  const token = tokens.get(name);
  if (!token) throw new Error(`No colour ${name}`);
  const [h, s, l] = token;
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    const value = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(8) + 0.0722 * channel(4);
}

function contrast(one: string, other: string): number {
  const [dark, light] = [luminance(one), luminance(other)].sort((a, b) => a - b);
  return (light + 0.05) / (dark + 0.05);
}

const SURFACES = ['background', 'card', 'popover', 'accent'];

describe('the colours', () => {
  it.each(
    SURFACES.flatMap((surface) =>
      ['foreground', 'muted-foreground', 'danger', 'warning', 'info'].map((text) => [text, surface])
    )
  )('%s can be read on %s', (text, surface) => {
    expect(contrast(text, surface)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['primary', 'destructive', 'secondary', 'accent', 'card', 'popover'])(
    'the text on %s can be read',
    (name) => expect(contrast(`${name}-foreground`, name)).toBeGreaterThanOrEqual(4.5)
  );

  it.each(
    ['background', 'card'].flatMap((surface) =>
      ['input', 'ring', 'primary'].map((line) => [line, surface])
    )
  )('the outline %s can be seen on %s', (line, surface) => {
    expect(contrast(line, surface)).toBeGreaterThanOrEqual(3);
  });
});
