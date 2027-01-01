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

import { useEffect, type ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { useAccount } from '@/stores/session';
import { MoreMenu, type MenuItem } from './MoreMenu';

export interface PageTab {
  to: string;
  label: string;
  count?: number;
  tone?: 'danger';
}

interface PageHeaderProps {
  title: string;
  count?: number;
  tabs?: PageTab[];
  search?: { value: string; onChange(value: string): void; placeholder: string };
  /** One filled button */
  action?: ReactNode;
  more?: MenuItem[];
}

/** The top of every page. Also names the browser tab: "Posts · mira · Isekai". */
export function PageHeader({ title, count, tabs, search, action, more }: PageHeaderProps) {
  const { username } = useAccount();
  useEffect(() => {
    document.title = `${title} · ${username} · Isekai`;
  }, [title, username]);

  return (
    <div className="mb-4 space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-[22px] font-semibold leading-7">
          {title}
          {count !== undefined && (
            <span className="ml-2 font-normal text-muted-foreground">
              {count.toLocaleString('en-US')}
            </span>
          )}
        </h1>
        {search && (
          <Input
            type="search"
            aria-label={search.placeholder}
            placeholder={search.placeholder}
            value={search.value}
            onChange={(event) => search.onChange(event.target.value)}
            className="w-full sm:w-64"
          />
        )}
        {action}
        {more && <MoreMenu items={more} label={`More for ${title}`} />}
      </div>
      {tabs && (
        <nav aria-label={title} className="flex flex-wrap gap-4 border-b">
          {tabs.map((tab) => (
            <NavLink
              key={tab.to}
              to={tab.to}
              end
              className={({ isActive }) =>
                cn(
                  'border-b-2 border-transparent py-2 text-sm text-muted-foreground',
                  isActive && 'border-primary text-foreground'
                )
              }
            >
              {tab.label}
              {tab.count !== undefined && (
                <span className={cn('ml-1', tab.tone === 'danger' && 'text-destructive')}>
                  {tab.count.toLocaleString('en-US')}
                </span>
              )}
            </NavLink>
          ))}
        </nav>
      )}
    </div>
  );
}
