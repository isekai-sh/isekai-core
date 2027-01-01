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
import { useIsWide } from '@/hooks/use-mobile';
import { cn } from '@/lib/utils';
import { useAccount } from '@/stores/session';

/** The title and the sections of Settings: a list on the left, or tabs on a narrow screen. */
export default function SettingsLayout() {
  const { isAdmin } = useAccount();
  const isWide = useIsWide();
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
      <PageHeader title="Settings" tabs={isWide ? undefined : sections} />
      <div className="lg:flex lg:items-start lg:gap-6">
        {isWide && (
          <nav aria-label="Settings" className="flex w-44 shrink-0 flex-col gap-1">
            {sections.map(({ to, label }) => (
              <NavLink
                key={to}
                to={to}
                className={({ isActive }) =>
                  cn(
                    'flex h-9 items-center rounded-md px-3 transition-colors touch:h-11',
                    isActive
                      ? 'bg-accent font-medium'
                      : 'text-muted-foreground hover:bg-accent hover:text-foreground'
                  )
                }
              >
                {label}
              </NavLink>
            ))}
          </nav>
        )}
        <div className="min-w-0 max-w-3xl flex-1 space-y-4">
          <Outlet />
        </div>
      </div>
    </>
  );
}
