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

import { Suspense, useEffect, useState } from 'react';
import {
  Folder,
  Home,
  Images,
  ListChecks,
  PanelLeftClose,
  PanelLeftOpen,
  Repeat,
  Settings,
  Sparkles,
  Tag,
  type LucideIcon,
} from 'lucide-react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import { AddImagesButton } from '@/components/add/AddImagesButton';
import { AddImagesHost } from '@/components/add/AddImagesHost';
import { AuthHealthBanner } from '@/components/AuthHealthBanner';
import { PageErrorBoundary } from '@/components/ErrorBoundary';
import { PostPanel } from '@/components/post/PostPanel';
import { HeaderSlot } from '@/components/shared/HeaderSlot';
import { ListSkeleton } from '@/components/shared/ListSkeleton';
import { PauseBanner } from '@/components/shared/PauseBanner';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { useIsWide } from '@/hooks/use-mobile';
import { useCounts } from '@/hooks/useCounts';
import { isPlainKey } from '@/lib/keyboard';
import { serverZoneName } from '@/lib/timezone';
import { cn } from '@/lib/utils';
import { useFrame } from '@/stores/frame';
import { useAccount } from '@/stores/session';
import { AccountSwitcher } from './AccountSwitcher';
import { OfflineBanner, useIsServerAway } from './OfflineBanner';
import { useScrollMemory } from './useScrollMemory';

interface Entry {
  to: string;
  label: string;
  icon: LucideIcon;
}
const MAIN: Entry[] = [
  { to: '/', label: 'Home', icon: Home },
  { to: '/review', label: 'Review', icon: ListChecks },
  { to: '/posts', label: 'Posts', icon: Images },
  { to: '/automations', label: 'Automations', icon: Repeat },
];
const MORE: Entry[] = [
  { to: '/sales', label: 'Sales', icon: Tag },
  { to: '/folders', label: 'Folders', icon: Folder },
  { to: '/generate', label: 'Generate', icon: Sparkles },
  { to: '/settings', label: 'Settings', icon: Settings },
];

/** What an entry says besides its name. `text` is for a screen reader. */
interface Badge {
  /** Without one it is a dot */
  count?: number;
  isBad?: boolean;
  text: string;
}

function useBadges(): Record<string, Badge | undefined> {
  const { data } = useCounts();
  if (!data) return {};
  const { review, failed, blockedAutomations: blocked } = data;
  return {
    '/review': review.total
      ? { count: review.total, text: `${review.total} to review` }
      : undefined,
    '/posts': failed.total
      ? { count: failed.total, isBad: true, text: `${failed.total} failed` }
      : undefined,
    '/automations': blocked ? { isBad: true, text: `${blocked} cannot post` } : undefined,
  };
}

/** Around every page: menu, account, banner, and the windows that any page can open. */
export function Frame() {
  const { needsReconnect } = useAccount();
  const isFull = useFrame((state) => state.isFull);
  const isWide = useIsWide();
  const badges = useBadges();
  const isServerAway = useIsServerAway();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useScrollMemory();

  return (
    <div className="min-h-dvh lg:flex">
      <a
        href="#page"
        onClick={(event) => {
          // Not as an address: the router would take it for a page
          event.preventDefault();
          document.getElementById('page')?.focus();
        }}
        className="fixed left-2 top-2 z-50 -translate-y-20 rounded-md bg-popover px-4 py-2 focus:translate-y-0"
      >
        Skip the menu
      </a>
      {isWide && <Sidebar badges={badges} />}

      <div
        className={cn(
          'min-w-0 flex-1 pb-[calc(4rem+env(safe-area-inset-bottom))]',
          isFull
            ? 'flex h-dvh flex-col pb-[calc(4rem+env(safe-area-inset-bottom)+var(--upload-bar,0px))] lg:pb-[var(--upload-bar,0px)]'
            : 'lg:pb-8'
        )}
      >
        <header className={cn('sticky top-0 z-30 border-b bg-background', isFull && 'hidden')}>
          <div className="mx-auto flex h-14 max-w-[1200px] items-center gap-2 px-4 lg:px-6">
            {!isWide && (
              <AccountSwitcher compact>
                {MORE.map(({ to, label, icon: Icon }) => (
                  <DropdownMenuItem key={to} asChild>
                    <Link to={to}>
                      <Icon aria-hidden="true" className="text-muted-foreground" />
                      {label}
                    </Link>
                  </DropdownMenuItem>
                ))}
                <p className="px-2 py-1.5 text-second text-muted-foreground">
                  Server time: {serverZoneName()}
                </p>
              </AccountSwitcher>
            )}
            <div ref={setSlot} className="flex min-w-0 flex-1 items-center" />
            <AddImagesButton />
          </div>
        </header>
        {isServerAway ? <OfflineBanner /> : needsReconnect ? <AuthHealthBanner /> : <PauseBanner />}
        <main
          id="page"
          tabIndex={-1}
          className={isFull ? 'min-h-0 flex-1' : 'mx-auto max-w-[1200px] px-4 py-4 lg:px-6'}
        >
          <HeaderSlot.Provider value={slot}>
            <PageErrorBoundary>
              <Suspense fallback={<ListSkeleton kind="rows" />}>
                <Outlet />
              </Suspense>
            </PageErrorBoundary>
          </HeaderSlot.Provider>
        </main>
      </div>

      {!isWide && <BottomBar badges={badges} />}

      <AddImagesHost />
      <PostPanel />
    </div>
  );
}

function Sidebar({ badges }: { badges: ReturnType<typeof useBadges> }) {
  const isSmall = useFrame((state) => state.isMenuSmall);
  const toggle = useFrame((state) => state.toggleMenu);
  useEffect(() => {
    const listen = (event: KeyboardEvent) => {
      if (isPlainKey(event, '[') && !document.querySelector('[role="dialog"]')) toggle();
    };
    window.addEventListener('keydown', listen);
    return () => window.removeEventListener('keydown', listen);
  }, [toggle]);
  const Toggle = isSmall ? PanelLeftOpen : PanelLeftClose;
  const toggleName = isSmall ? 'Show the whole menu' : 'Show only icons';
  const zone = `Server time: ${serverZoneName()}`;
  const entry = ({ to, label, icon: Icon }: Entry) => (
    <NavLink
      key={to}
      to={to}
      end={to === '/'}
      title={isSmall ? label : undefined}
      className={({ isActive }) =>
        cn(
          'relative flex h-9 items-center gap-3 rounded-md transition-colors touch:h-11',
          isSmall ? 'justify-center' : 'px-3',
          isActive
            ? 'bg-accent font-medium'
            : 'text-muted-foreground hover:bg-accent hover:text-foreground'
        )
      }
    >
      <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
      <span className={isSmall ? 'sr-only' : 'mr-auto'}>{label}</span>
      <BadgeMark
        badge={badges[to]}
        isSmall={isSmall}
        className={isSmall ? 'absolute right-1.5 top-1.5' : undefined}
      />
    </NavLink>
  );
  return (
    <aside
      className={cn(
        'sticky top-0 flex h-dvh shrink-0 flex-col overflow-y-auto overflow-x-hidden border-r pb-3',
        isSmall ? 'w-16 px-2' : 'w-[216px] px-3'
      )}
    >
      <div
        className={cn(
          'mb-2 flex h-14 shrink-0 items-center [&>button]:w-full',
          // The arrow has no room beside the picture
          isSmall ? '[&>button>svg]:hidden' : '[&>button]:justify-start'
        )}
      >
        <AccountSwitcher compact={isSmall} />
      </div>
      <nav aria-label="Main" className="flex flex-col gap-1">
        {MAIN.map(entry)}
        <hr className="my-2" />
        {MORE.map(entry)}
      </nav>
      <div className="mt-auto pt-4">
        <button
          type="button"
          onClick={toggle}
          aria-label={toggleName}
          aria-keyshortcuts="["
          title={`${toggleName} ([)`}
          className={cn(
            'flex h-9 w-full items-center gap-3 rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground touch:h-11',
            isSmall ? 'justify-center' : 'px-3'
          )}
        >
          <Toggle aria-hidden="true" className="h-4 w-4 shrink-0" />
          {!isSmall && <span>Collapse</span>}
        </button>
        <p
          title={zone}
          className={cn(
            'pt-2 text-muted-foreground',
            isSmall ? 'text-center text-xs' : 'px-3 text-second'
          )}
        >
          {isSmall ? (
            <>
              <span className="sr-only">Server time: </span>
              {serverZoneName()}
            </>
          ) : (
            zone
          )}
        </p>
      </div>
    </aside>
  );
}

function BadgeMark({
  badge,
  isSmall = false,
  className,
}: {
  badge?: Badge;
  /** A dot, also if there is a count */
  isSmall?: boolean;
  className?: string;
}) {
  if (!badge) return null;
  const { count, isBad, text } = badge;
  return (
    <span title={text} className={cn('flex items-center', className)}>
      <span className="sr-only">, {text}</span>
      {count === undefined || isSmall ? (
        <span
          aria-hidden="true"
          className={cn('h-2 w-2 rounded-full', isBad ? 'bg-danger' : 'bg-foreground')}
        />
      ) : (
        <span
          aria-hidden="true"
          className={cn(
            'min-w-5 rounded-full px-1.5 py-0.5 text-center text-xs tabular-nums leading-4',
            isBad ? 'bg-destructive font-medium text-white' : 'bg-secondary text-foreground'
          )}
        >
          {count.toLocaleString('en-US')}
        </span>
      )}
    </span>
  );
}

function BottomBar({ badges }: { badges: ReturnType<typeof useBadges> }) {
  return (
    <nav
      aria-label="Main"
      className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-4 border-t bg-background pb-[env(safe-area-inset-bottom)]"
    >
      {MAIN.map(({ to, label, icon: Icon }) => (
        <NavLink
          key={to}
          to={to}
          end={to === '/'}
          className={({ isActive }) =>
            cn(
              'relative flex h-16 flex-col items-center justify-center gap-1 text-xs focus-visible:outline-offset-[-2px]',
              isActive ? 'font-medium' : 'text-muted-foreground'
            )
          }
        >
          {({ isActive }) => (
            <>
              <span
                className={cn(
                  'flex h-7 w-14 items-center justify-center rounded-full',
                  isActive && 'bg-accent'
                )}
              >
                <Icon aria-hidden="true" className="h-5 w-5" />
              </span>
              {label}
              {/* After the name, for a screen reader */}
              <BadgeMark badge={badges[to]} className="absolute left-[calc(50%+4px)] top-1" />
            </>
          )}
        </NavLink>
      ))}
    </nav>
  );
}
