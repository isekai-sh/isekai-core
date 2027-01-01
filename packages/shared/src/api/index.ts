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

/**
 * The contract between the app and the API. Types and limits only, so the frontend can import it.
 * All routes are under /api and see only the account that the request names.
 */
export * from './agent-requests.js';
export * from './automations.js';
export * from './coming-up.js';
export * from './common.js';
export * from './connections.js';
export * from './history.js';
export * from './home.js';
export * from './posts.js';
export * from './sales.js';
export * from './session.js';
