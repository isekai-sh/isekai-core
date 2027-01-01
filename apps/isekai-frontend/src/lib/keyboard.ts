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

const TYPING = 'input, textarea, select, [contenteditable="true"], [role="textbox"]';
/** They have their own keys, or ask something that comes first. */
const IN_FRONT = '[role="menu"], [role="listbox"], [role="alertdialog"]';

/** Whether the keyboard is in a field. A checkbox takes no letters. */
export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement && ['checkbox', 'radio'].includes(target.type)) {
    return false;
  }
  return target.closest(TYPING) !== null;
}

/**
 * For a shortcut of one letter: nothing while typing, with a modifier, for a key that is held, in
 * a menu or a question, or if something else already used the key.
 */
export function isPlainKey(event: KeyboardEvent, key: string): boolean {
  return (
    event.key.toLowerCase() === key &&
    !event.defaultPrevented &&
    !event.repeat &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey &&
    !isTyping(event.target) &&
    document.querySelector(IN_FRONT) === null
  );
}
