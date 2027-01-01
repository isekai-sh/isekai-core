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

import { lazy, type ComponentType } from 'react';

/** The code of a page could not be loaded. Trying again needs a fresh start of the app. */
export class PageLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PageLoadError';
  }
}

const RELOADED_AT = 'isekai:reloaded-at';
/** A second failure this soon means that loading the app anew does not help. */
const RELOAD_GAP_MS = 60_000;
/** Somebody may choose to stay, for example because an upload is running. */
const STAYED_AFTER_MS = 5_000;

/** True once per minute, and never without a place to remember it, so that it cannot go in circles. */
function mayReload(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOADED_AT));
    if (Date.now() - last < RELOAD_GAP_MS) return false;
    sessionStorage.setItem(RELOADED_AT, String(Date.now()));
    return true;
  } catch {
    return false;
  }
}

/** Whether the app itself can be loaded. Reloading without that would leave an empty window. */
export async function isAppServed(): Promise<boolean> {
  try {
    return (await fetch(window.location.href, { cache: 'no-store' })).ok;
  } catch {
    return false;
  }
}

/**
 * Runs the import of a page. After an update of Isekai the files of the version in this tab are
 * gone, so the page is opened with the new version instead.
 */
export async function loadPage<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch {
    if (!(await isAppServed())) {
      throw new PageLoadError('Isekai did not answer. Check your connection and try again.');
    }
    if (mayReload()) {
      window.location.reload();
      await new Promise((resolve) => setTimeout(resolve, STAYED_AFTER_MS));
    }
    throw new PageLoadError('Isekai was updated. Retry opens this page in the new version.');
  }
}

/** `lazy` for the pages of the app. */
export const lazyPage = <P>(load: () => Promise<{ default: ComponentType<P> }>) =>
  lazy(() => loadPage(load));
