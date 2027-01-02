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

import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Search } from 'lucide-react';
import { NavLink } from 'react-router-dom';
import { Input } from '@/components/ui/input';
import { useIsWide } from '@/hooks/use-mobile';
import { isPlainKey } from '@/lib/keyboard';
import { cn } from '@/lib/utils';
import { useAccount } from '@/stores/session';
import { HeaderSlot } from './HeaderSlot';
import { MoreMenu, type MenuItem } from './MoreMenu';

export interface PageTab {
  to: string;
  label: string;
  count?: number;
  tone?: 'danger';
}

/** The name in the browser's tab */
export function useWindowTitle(title: string): void {
  const { username } = useAccount();
  useEffect(() => {
    document.title = `${title} · ${username} · Isekai`;
  }, [title, username]);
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

/**
 * The title and tools of every page. They go into the bar of the frame, next to Add images; on a
 * narrow screen the search and the button get a line of their own. Also names the browser tab:
 * "Posts · mira · Isekai".
 */
export function PageHeader({ title, count, tabs, search, action, more }: PageHeaderProps) {
  const slot = useContext(HeaderSlot);
  const isWide = useIsWide();
  useWindowTitle(title);

  const tools = (
    <>
      {search && <SearchField {...search} />}
      {action}
    </>
  );
  const bar = (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <h1 className="mr-auto min-w-0 truncate text-title">
        {title}
        {count !== undefined && (
          <span className="ml-2 font-normal tabular-nums text-muted-foreground">
            {count.toLocaleString('en-US')}
          </span>
        )}
      </h1>
      {isWide && tools}
      {more && <MoreMenu items={more} label={`More for ${title}`} />}
    </div>
  );

  return (
    <>
      {slot ? createPortal(bar, slot) : slot === undefined && bar}
      {!isWide && (search || action) && (
        <div className="mb-3 flex flex-wrap items-center gap-2">{tools}</div>
      )}
      {tabs && (
        <nav
          aria-label={title}
          className="-mx-4 mb-4 flex gap-4 overflow-x-auto border-b px-4 lg:mx-0 lg:gap-6 lg:px-0"
        >
          {tabs.map((tab) => (
            <NavLink
              key={tab.to}
              to={tab.to}
              end
              className={({ isActive }) =>
                cn(
                  'flex h-11 shrink-0 items-center gap-1.5 border-b-2 text-sm transition-colors focus-visible:outline-offset-[-2px]',
                  isActive
                    ? 'border-foreground font-medium'
                    : 'border-transparent text-muted-foreground hover:text-foreground'
                )
              }
            >
              {tab.label}
              {tab.count !== undefined && (
                <span
                  className={cn(
                    'tabular-nums',
                    tab.tone === 'danger' ? 'text-danger' : 'text-muted-foreground'
                  )}
                >
                  {tab.count.toLocaleString('en-US')}
                </span>
              )}
            </NavLink>
          ))}
        </nav>
      )}
    </>
  );
}

const SEARCH_DELAY_MS = 200;

/**
 * Keeps what is typed itself. Pages have the search in their address, which comes back later than
 * the next key, so letters would get lost on the way.
 */
function SearchField({ value, onChange, placeholder }: NonNullable<PageHeaderProps['search']>) {
  const field = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(value);
  const told = useRef(value);
  useEffect(() => {
    // Changed by something else, such as Back
    if (value === told.current) return;
    told.current = value;
    setText(value);
  }, [value]);
  const tell = useRef(onChange);
  tell.current = onChange;
  const search = (typed: string) => {
    if (typed === told.current) return;
    told.current = typed;
    tell.current(typed);
  };
  useEffect(() => {
    if (text === told.current) return;
    const timer = setTimeout(() => search(text), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text]);
  useEffect(() => {
    const focus = (event: KeyboardEvent) => {
      if (!isPlainKey(event, '/') || document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      field.current?.focus();
    };
    window.addEventListener('keydown', focus);
    return () => window.removeEventListener('keydown', focus);
  }, []);

  return (
    <div className="relative min-w-0 flex-1 basis-40 lg:w-64 lg:flex-none">
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        ref={field}
        type="search"
        aria-label={placeholder}
        aria-keyshortcuts="/"
        placeholder={placeholder}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          // The page is back at once
          if (!event.target.value) search('');
        }}
        onKeyDown={(event) => event.key === 'Enter' && search(text)}
        className="pl-9"
      />
    </div>
  );
}
