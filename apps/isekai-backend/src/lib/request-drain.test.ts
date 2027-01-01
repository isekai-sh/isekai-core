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

import { createServer, type Server, type ServerResponse } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { trackRequests } from './request-drain.js';

let server: Server;
let drain: () => Promise<void>;
let port: number;
let open: ServerResponse[];

beforeEach(async () => {
  open = [];
  server = createServer((_request, response) => void open.push(response));
  drain = trackRequests(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
afterEach(() => server.closeAllConnections());

it('lets a running request finish and takes no new ones', async () => {
  const answer = fetch(`http://127.0.0.1:${port}`).then((response) => response.text());
  await vi.waitFor(() => expect(open).toHaveLength(1));

  const drained = vi.fn();
  const done = drain().then(drained);
  await expect(fetch(`http://127.0.0.1:${port}`)).rejects.toThrow();
  expect(drained).not.toHaveBeenCalled();

  open[0].end('saved');
  expect(await answer).toBe('saved');
  await done;
});

it('does not wait for connections that were never used', async () => {
  const socket = connect(port, '127.0.0.1');
  await new Promise((resolve) => server.once('connection', resolve));
  socket.on('error', () => {});
  await drain();
});
