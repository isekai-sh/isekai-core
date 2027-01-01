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

import { useState } from 'react';
import { accountColor } from '@/lib/account-color';
import { cn } from '@/lib/utils';
import { useSessionStore } from '@/stores/session';

interface AccountPictureProps {
  account: { id: string; username: string; picture: string | null };
  className?: string;
}

/** The picture of an account with a ring in its colour, or its first letter. */
export function AccountPicture({ account, className }: AccountPictureProps) {
  const [isBroken, setBroken] = useState(false);
  const accounts = useSessionStore((state) => state.accounts);
  const shape = cn('h-7 w-7 shrink-0 rounded-full border-2 p-px', className);
  const style = { borderColor: accountColor(account.id, accounts) };
  return account.picture && !isBroken ? (
    <img
      src={account.picture}
      alt=""
      className={cn(shape, 'object-cover')}
      style={style}
      onError={() => setBroken(true)}
    />
  ) : (
    <span
      aria-hidden="true"
      className={cn(shape, 'flex items-center justify-center bg-secondary text-xs font-semibold')}
      style={style}
    >
      {account.username[0]?.toUpperCase()}
    </span>
  );
}
