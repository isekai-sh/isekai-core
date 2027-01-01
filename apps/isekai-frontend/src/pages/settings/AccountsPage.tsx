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

import { useSessionStore } from '@/stores/session';

export default function AccountsPage() {
  const accounts = useSessionStore((state) => state.accounts);
  return (
    <ul className="divide-y">
      {accounts.map(({ id, username, needsReconnect }) => (
        <li key={id} className="flex justify-between py-3 text-sm">
          <span className="font-medium">{username}</span>
          <span className="text-muted-foreground">
            {needsReconnect ? 'Reconnect needed' : 'Connected'}
          </span>
        </li>
      ))}
    </ul>
  );
}
