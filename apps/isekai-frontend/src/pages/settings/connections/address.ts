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

import type { Connections } from '@isekai/shared/api';
import { API_URL } from '@/lib/request';

/**
 * Where other tools reach this server. An absolute API address of the app is the one that surely
 * works. Otherwise the server says where it was asked.
 */
export function serverAddress(connections: Connections, apiUrl = API_URL): string {
  return /^https?:\/\//.test(apiUrl) ? new URL(apiUrl).origin : connections.uploadAddress;
}
