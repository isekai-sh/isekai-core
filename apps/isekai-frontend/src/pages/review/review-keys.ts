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

/** Where typing, or a widget with its own keys, needs every key. */
const TYPING = [
  'input:not([type="checkbox"]):not([type="button"])',
  ...['textarea', 'select', '[contenteditable="true"]'],
  ...['combobox', 'listbox', 'option', 'menu', 'menuitem', 'radio', 'tab', 'slider'].map(
    (role) => `[role="${role}"]`
  ),
].join();
const CONTROL = 'button, a[href], summary, input';
const WINDOW = ['dialog', 'alertdialog', 'menu', 'listbox']
  .map((role) => `[role="${role}"]`)
  .join();

/** A tile is a button, but Enter and Space on it mean the same as anywhere else on the page. */
export const TILE = 'data-review-tile';

const matches = (target: EventTarget | null, selector: string) =>
  target instanceof Element && target.closest(selector) !== null;

/**
 * The key that was meant for the page, or null. A key that is held down, that comes with Ctrl,
 * Alt or Cmd, that types something or that belongs to an open window must not decide anything.
 */
export function pageKey(event: KeyboardEvent): string | null {
  const { key, shiftKey, target } = event;
  if (event.defaultPrevented || event.repeat || event.isComposing) return null;
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if (shiftKey && !key.startsWith('Arrow') && key !== '?') return null;
  if (matches(target, TYPING) || document.querySelector(WINDOW)) return null;
  const isPress = key === 'Enter' || key === ' ';
  if (isPress && matches(target, CONTROL) && !matches(target, `[${TILE}]`)) return null;
  return key.length === 1 ? key.toLowerCase() : key;
}
