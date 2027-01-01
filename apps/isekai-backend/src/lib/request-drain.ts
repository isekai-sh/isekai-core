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

import type { Server } from 'node:http';
import type { Socket } from 'node:net';

/**
 * Watch the requests of a server.
 *
 * @returns a function that takes no new requests and resolves when the running ones are
 * answered. Node's own `close` also waits for connections that browsers opened in advance and
 * never used, which can take a minute.
 */
export function trackRequests(server: Server): () => Promise<void> {
  const sockets = new Set<Socket>();
  const busy = new Set<Socket>();
  let isDraining = false;

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  server.on('request', (request, response) => {
    const { socket } = request;
    busy.add(socket);
    response.on('close', () => {
      busy.delete(socket);
      if (isDraining) socket.destroySoon();
    });
  });

  return () =>
    new Promise((resolve) => {
      isDraining = true;
      server.close(() => resolve());
      for (const socket of sockets) if (!busy.has(socket)) socket.destroy();
    });
}
