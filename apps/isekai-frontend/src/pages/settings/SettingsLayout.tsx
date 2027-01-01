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

import { NavLink, Outlet } from 'react-router-dom';
import { PageHeader } from '@/components/shared/PageHeader';
import { cn } from '@/lib/utils';
import { useAccount } from '@/stores/session';

/** The title and the sections of Settings: a list on the left, on a phone all of them on top. */
export default function SettingsLayout() {
  const { isAdmin } = useAccount();
  const sections = [
    { to: '/settings/accounts', label: 'Accounts' },
    { to: '/settings/connections', label: 'Connections' },
    { to: '/settings/saved', label: 'Saved text' },
    ...(isAdmin
      ? [
          { to: '/settings/people', label: 'People' },
          { to: '/settings/server', label: 'Server' },
        ]
      : []),
  ];
  return (
    <>
      <PageHeader title="Settings" />
      <div className="flex flex-col gap-4 md:flex-row md:items-start md:gap-6">
        <nav
          aria-label="Settings"
          className="flex shrink-0 flex-wrap gap-2 md:w-44 md:flex-col md:gap-1"
        >
          {sections.map(({ to, label }) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                cn(
                  'flex min-h-11 items-center rounded-md border px-3 text-sm hover:bg-secondary md:min-h-9 md:border-transparent',
                  isActive && 'border-primary bg-secondary font-medium md:border-transparent'
                )
              }
            >
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="min-w-0 max-w-3xl flex-1 space-y-4">
          <Outlet />
        </div>
      </div>
    </>
  );
}
