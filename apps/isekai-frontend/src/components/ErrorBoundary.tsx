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

import { Component, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import { ErrorState } from '@/components/ErrorState';
import { isAppServed, PageLoadError } from '@/lib/lazy-page';

interface ErrorBoundaryProps {
  children: ReactNode;
  fallback: (reset: () => void, error: unknown) => ReactNode;
  /** A new value tries the children again. */
  resetKey?: unknown;
}

/** Keeps an error while rendering from blanking everything around it. */
class ErrorBoundary extends Component<ErrorBoundaryProps, { failed: boolean; error?: unknown }> {
  state: { failed: boolean; error?: unknown } = { failed: false };

  static getDerivedStateFromError(error: unknown) {
    return { failed: true, error };
  }

  componentDidUpdate({ resetKey }: ErrorBoundaryProps) {
    if (this.state.failed && resetKey !== this.props.resetKey) this.reset();
  }

  reset = () => this.setState({ failed: false, error: undefined });

  render() {
    return this.state.failed
      ? this.props.fallback(this.reset, this.state.error)
      : this.props.children;
  }
}

const REASON = new Error('This is a fault in Isekai. Your work on the server is safe.');

/** Around the page of a layout. The menu stays, and opening another page works. */
export function PageErrorBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const queryClient = useQueryClient();
  return (
    <ErrorBoundary
      resetKey={pathname}
      fallback={(reset, error) =>
        error instanceof PageLoadError ? (
          <ErrorState
            title="This page could not be opened"
            error={error}
            onRetry={async () => {
              if (await isAppServed()) window.location.reload();
            }}
          />
        ) : (
          <ErrorState
            title="This page stopped working"
            error={REASON}
            onRetry={() => {
              // The data of the page may be the cause
              queryClient.removeQueries({ type: 'inactive' });
              reset();
            }}
          />
        )
      }
    >
      {children}
    </ErrorBoundary>
  );
}

/** Around the whole app. */
export function AppErrorBoundary({ children }: { children: ReactNode }) {
  return (
    <ErrorBoundary
      fallback={() => (
        <div className="flex h-screen">
          <ErrorState
            title="Isekai stopped working"
            error={REASON}
            onRetry={() => window.location.reload()}
          />
        </div>
      )}
    >
      {children}
    </ErrorBoundary>
  );
}
