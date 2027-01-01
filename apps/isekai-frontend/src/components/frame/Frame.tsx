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

import { Suspense } from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import { AddImagesButton } from '@/components/add/AddImagesButton';
import { AddImagesHost } from '@/components/add/AddImagesHost';
import { AuthHealthBanner } from '@/components/AuthHealthBanner';
import { PageErrorBoundary } from '@/components/ErrorBoundary';
import { PostPanel } from '@/components/post/PostPanel';
import { ListSkeleton } from '@/components/shared/ListSkeleton';
import { PauseBanner } from '@/components/shared/PauseBanner';
import { TopLoadingBar } from '@/components/TopLoadingBar';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { useCounts } from '@/hooks/useCounts';
import { serverZoneName } from '@/lib/timezone';
import { cn } from '@/lib/utils';
import { useAccount } from '@/stores/session';
import { AccountSwitcher } from './AccountSwitcher';

const MAIN = [
  { to: '/', label: 'Home' },
  { to: '/review', label: 'Review' },
  { to: '/posts', label: 'Posts' },
  { to: '/automations', label: 'Automations' },
];
const MORE = [
  { to: '/sales', label: 'Sales' },
  { to: '/folders', label: 'Folders' },
  { to: '/generate', label: 'Generate' },
  { to: '/settings', label: 'Settings' },
];

/** Around every page: menu, account, banner, and the windows that any page can open. */
export function Frame() {
  const { needsReconnect } = useAccount();
  const { data: counts } = useCounts();
  const badges: Record<string, string | undefined> = {
    '/review': counts?.review.total ? String(counts.review.total) : undefined,
    '/posts': counts?.failed.total ? `${counts.failed.total} failed` : undefined,
    '/automations': counts?.blockedAutomations
      ? `${counts.blockedAutomations} cannot post`
      : undefined,
  };

  const entry = ({ to, label }: { to: string; label: string }) => (
    <NavLink
      key={to}
      to={to}
      end={to === '/'}
      className={({ isActive }) =>
        cn(
          'flex items-center justify-between gap-2 rounded-md px-3 py-2 text-sm hover:bg-secondary',
          isActive && 'bg-secondary font-medium'
        )
      }
    >
      {label}
      {badges[to] && <span className="text-xs text-muted-foreground">{badges[to]}</span>}
    </NavLink>
  );

  return (
    <div className="min-h-screen lg:flex">
      <TopLoadingBar />
      <aside className="sticky top-0 hidden h-screen w-[216px] shrink-0 flex-col gap-1 border-r p-3 lg:flex">
        <AccountSwitcher />
        <nav aria-label="Main" className="flex flex-col gap-1">
          {MAIN.map(entry)}
          <hr className="my-2" />
          {MORE.map(entry)}
        </nav>
        <p className="mt-auto px-3 text-xs text-muted-foreground">Times: {serverZoneName()}</p>
      </aside>

      <div className="min-w-0 flex-1 pb-16 lg:pb-0">
        <header className="flex items-center justify-end gap-2 border-b px-4 py-2">
          <div className="mr-auto lg:hidden">
            <AccountSwitcher compact>
              {MORE.map(({ to, label }) => (
                <DropdownMenuItem key={to} asChild>
                  <Link to={to}>{label}</Link>
                </DropdownMenuItem>
              ))}
              <p className="px-2 py-1.5 text-xs text-muted-foreground">Times: {serverZoneName()}</p>
            </AccountSwitcher>
          </div>
          <AddImagesButton />
        </header>
        {needsReconnect ? <AuthHealthBanner /> : <PauseBanner />}
        <main className="mx-auto max-w-[1200px] p-4">
          <PageErrorBoundary>
            <Suspense fallback={<ListSkeleton kind="rows" />}>
              <Outlet />
            </Suspense>
          </PageErrorBoundary>
        </main>
      </div>

      <nav
        aria-label="Main"
        className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-4 border-t bg-background lg:hidden"
      >
        {MAIN.map(entry)}
      </nav>

      <AddImagesHost />
      <PostPanel />
    </div>
  );
}
