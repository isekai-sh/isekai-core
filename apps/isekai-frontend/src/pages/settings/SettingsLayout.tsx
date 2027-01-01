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

import { Outlet } from 'react-router-dom';
import { PageHeader } from '@/components/shared/PageHeader';
import { useAccount } from '@/stores/session';

/** The title and the sections of Settings. */
export default function SettingsLayout() {
  const { isAdmin } = useAccount();
  return (
    <>
      <PageHeader
        title="Settings"
        tabs={[
          { to: '/settings/accounts', label: 'Accounts' },
          { to: '/settings/connections', label: 'Connections' },
          { to: '/settings/saved', label: 'Saved text' },
          ...(isAdmin
            ? [
                { to: '/settings/people', label: 'People' },
                { to: '/settings/server', label: 'Server' },
              ]
            : []),
        ]}
      />
      <Outlet />
    </>
  );
}
