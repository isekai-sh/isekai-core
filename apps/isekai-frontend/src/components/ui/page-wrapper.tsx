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

import { cn } from '@/lib/utils';

interface PageWrapperProps {
  children: React.ReactNode;
  className?: string;
}

/**
 * Page root wrapper - a flex column. The document scrolls, never a box in it.
 * All pages should use this as their root element.
 */
export function PageWrapper({ children, className }: PageWrapperProps) {
  return <div className={cn('flex flex-col', className)}>{children}</div>;
}

/**
 * Header area.
 * Use for page titles, action buttons, filters.
 */
export function PageHeader({ children, className }: PageWrapperProps) {
  return <div className={cn('flex-shrink-0 pb-4', className)}>{children}</div>;
}

/**
 * Content area.
 * All main page content should go here.
 */
export function PageContent({ children, className }: PageWrapperProps) {
  return <div className={cn('min-w-0', className)}>{children}</div>;
}

/**
 * Split-panel content layout for side-by-side views.
 * Use for pages like Review with two panels.
 */
export function PageSplitContent({ children, className }: PageWrapperProps) {
  return <div className={cn('flex gap-4', className)}>{children}</div>;
}
