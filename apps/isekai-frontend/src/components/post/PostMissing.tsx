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

import { ErrorState } from '@/components/ErrorState';
import { EmptyState } from '@/components/shared/EmptyState';
import { Button } from '@/components/ui/button';
import { addressOf } from '@/lib/account-address';
import { ApiError } from '@/lib/request';
import { useSessionStore } from '@/stores/session';

/** Why a post cannot be shown: deleted, of another account, or not loaded. */
export function PostMissing({
  id,
  error,
  onRetry,
}: {
  id: string;
  error: unknown;
  onRetry(): unknown;
}) {
  const accounts = useSessionStore((state) => state.accounts);
  if (error instanceof ApiError && error.status === 404) {
    return <EmptyState title="This post was deleted." />;
  }
  if (error instanceof ApiError && error.code === 'other_account') {
    const owner = accounts.find((account) => account.id === error.body?.accountId);
    if (owner) {
      return (
        <EmptyState
          title={`This post is of ${owner.username}.`}
          action={
            <Button asChild>
              {/* Another account is another page load */}
              <a href={addressOf(owner.username, `/post/${id}`)}>Open it as {owner.username}</a>
            </Button>
          }
        />
      );
    }
  }
  return <ErrorState title="This post could not be loaded" error={error} onRetry={onRetry} />;
}
