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

import type { ReactElement } from 'react';
import { expect, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { render, screen } from './test-utils';

const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    // More than the client waits, so it does not try again by itself
    headers: { 'Content-Type': 'application/json', 'Retry-After': '10' },
  });

/** A server that fails every request until `recover`, and then answers them with `body`. */
export function startOutage(body: unknown, status = 200): { recover: () => void } {
  let isDown = true;
  vi.stubGlobal('fetch', async () =>
    isDown ? answer(503, { message: 'The server is down' }) : answer(status, body)
  );
  return {
    recover: () => {
      isDown = false;
    },
  };
}

/** Renders a page as the route of an address. */
export function renderAt(address: string, pattern: string, page: ReactElement) {
  window.history.replaceState(null, '', address);
  return render(
    <Routes>
      <Route path={pattern} element={page} />
    </Routes>
  );
}

/** What could not be loaded says so and offers Retry. It never looks empty or missing (H11). */
export async function expectReasonAndRetry(
  { recover }: { recover: () => void },
  title: string,
  empty: RegExp
): Promise<void> {
  expect(await screen.findByText(title)).toBeInTheDocument();
  expect(screen.getByText('The server is down')).toBeInTheDocument();
  expect(screen.queryByText(empty)).not.toBeInTheDocument();

  recover();
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText(empty)).toBeInTheDocument();
  expect(screen.queryByText(title)).not.toBeInTheDocument();
}
